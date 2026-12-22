// Speech generation (text-to-speech) runtime — mirror of go/speech.go (ADR-049).
//
// Pre-flight validation (model + text or lines required; voice or speakers;
// provider supports speech; model known; speakers and style the model takes)
// runs before any HTTP call. Voices are free-form: there is no catalogue.
// Five wire shapes: SpeechInworld (base64 audio at audioContent),
// SpeechOpenAI (raw audio body), SpeechGemini (Interactions API, base64
// audio in steps[]), SpeechMiniMax (hex audio at data.audio) and SpeechXAI
// (raw audio body). Sync, single AudioData.

import { PROVIDERS, type ProviderSpec } from "./providers/providers.ts";
import {
  type SpeechGenDef,
  type SpeechModelDef,
  speechGenConfig,
} from "./providers/speech_gen.ts";
import { writeJson } from "./json_text.ts";
import { APIError, ValidationError } from "./errors.ts";
import { buildAuthHeaders } from "./request.ts";
import { firePost, firePre } from "./middleware.ts";
import type { Event, MiddlewareFn } from "./providers/middleware.ts";
import type { Provider, SpeechLine, SpeechSpeaker } from "./types.ts";

export type { AudioData, SpeechResponse } from "./structs.ts";
import type { AudioData, SpeechResponse } from "./structs.ts";
import { sendHTTP, baseUrlOverride } from "./http.ts";
import { apiErrorFromReply } from "./error_reply.ts";
import { catalogueHint, fallbackMime, lookupModel, statedFalseBlocks, withHint } from "./model_lookup.ts";

/**
 * SpeechRequest carries a single text utterance to speak (single-turn, no
 * Message/Role wrapper — ADR-049 SPK-003), the model, and a free-form voice
 * id. Speakers and lines make a multi-speaker request, in which text is empty;
 * style is an optional delivery style (BUG-091).
 */
export interface SpeechRequest {
  model: string;
  voice: string;
  text: string;
  style?: string;
  speakers?: SpeechSpeaker[];
  lines?: SpeechLine[];
}

export interface SpeechOptions {
  signal?: AbortSignal;
  /**
   * Pre/post hooks that fire around the speech request. Op is
   * "speech_generation"; the pre phase can veto. Plumbed by the typed
   * builder's `.addMiddleware()` chain method.
   */
  middleware?: MiddlewareFn[];
}

export async function generateSpeech(
  provider: Provider,
  request: SpeechRequest,
  options: SpeechOptions = {},
): Promise<SpeechResponse> {
  const prepared = prepareSpeech(provider, request);
  const { sgCfg, model, listed } = prepared;
  const baseEvent: Event = {
    op: "speech_generation",
    phase: "pre",
    provider: provider.name,
    model: request.model,
    modelUnlisted: !listed,
  };
  const veto = firePre(options.middleware, baseEvent);
  if (veto) throw veto;
  const start = performance.now();

  try {
    const wire = buildSpeechWire(prepared);
    const httpResp = await sendHTTP(wire.url, {
      method: "POST",
      headers: wire.headers,
      body: wire.body,
      signal: options.signal,
    }, provider.timeoutMs, provider.fetch);

    // Read the raw bytes: the OpenAI shape returns binary audio (not JSON), so
    // we cannot text-decode + JSON.parse unconditionally.
    const respBytes = new Uint8Array(await httpResp.arrayBuffer());
    if (!httpResp.ok) {
      throw apiErrorFromReply(prepared.cfg, httpResp.status, httpResp.headers, new TextDecoder().decode(respBytes));
    }

    const result = parseSpeechResponse(
      provider.name,
      sgCfg.audioEncoding,
      fallbackMime(sgCfg.models, model),
      respBytes,
    );
    firePost(options.middleware, {
      ...baseEvent,
      usage: result.usage,
      duration: performance.now() - start,
    });
    return result;
  } catch (caught) {
    const err = withHint(caught, speechHint(model, request));
    firePost(options.middleware, {
      ...baseEvent,
      err: err instanceof Error ? err : new Error(String(err)),
      duration: performance.now() - start,
    });
    throw err;
  }
}

// PreparedSpeech is a validated speech call (ADR-106 PRV-006).
interface PreparedSpeech {
  provider: Provider;
  request: SpeechRequest;
  cfg: ProviderSpec;
  sgCfg: SpeechGenDef;
  model: SpeechModelDef | undefined;
  listed: boolean;
}

/**
 * previewSpeechRequest returns the exact JSON body generateSpeech would POST,
 * after the same validation, with no middleware and no network (ADR-106).
 */
export function previewSpeechRequest(provider: Provider, request: SpeechRequest): string {
  return buildSpeechWire(prepareSpeech(provider, request)).body;
}

// prepareSpeech runs every pre-flight check; generateSpeech and
// previewSpeechRequest share it.
function prepareSpeech(provider: Provider, request: SpeechRequest): PreparedSpeech {
  const cfg = PROVIDERS[provider.name];
  if (!cfg) {
    throw new ValidationError("provider", `unknown: ${provider.name}`);
  }
  if (!provider.apiKey) {
    throw new ValidationError("apiKey", "required");
  }
  if (!request.model) {
    throw new ValidationError("model", "required for speech generation");
  }
  validateSpeechInputs(request);

  const sgCfg = speechGenConfig(provider.name);
  if (!sgCfg) {
    throw new ValidationError(
      "provider",
      `${provider.name} does not support speech generation`,
    );
  }
  // ADR-102 MPT-001: an unlisted model (undefined) is sent as given.
  const { model, listed } = lookupModel(sgCfg.models, request.model);
  validateSpeechModel(request, sgCfg, model);

  return { provider, request, cfg, sgCfg, model, listed };
}

// buildSpeechWire builds the URL, headers and body the terminal sends. The body
// is serialized here, once, so the preview and the send share it.
function buildSpeechWire(
  prepared: PreparedSpeech,
): { url: string; headers: Record<string, string>; body: string } {
  const { provider, request, cfg, sgCfg } = prepared;
  // Speech base: explicit override > the config's distinct speech base
  // (MiniMax, HANDOFF-094) > chat base — the music base contract.
  const baseUrl = baseUrlOverride(provider) || sgCfg.baseUrl || cfg.baseUrl;
  const authHeaders = buildAuthHeaders(provider, cfg);
  const { url, body } = dispatchSpeechHTTP(cfg, sgCfg, request, baseUrl);
  return {
    url,
    headers: { ...authHeaders, "content-type": "application/json" },
    body: writeJson(body),
  };
}

// speechHint names the stated facts of a listed speech model the request
// contradicts: a speech style (ADR-102 MPT-008). An unlisted model
// (undefined) and an unknown fact give none. Exported for tests only; the
// package barrel does not re-export it.
export function speechHint(model: SpeechModelDef | undefined, request: SpeechRequest): string {
  const styled = !!request.style || (request.lines ?? []).some((l) => !!l.style);
  if (model === undefined || !styled || model.supportsSpeechStyle !== false) return "";
  return catalogueHint(model.modelId, ["no speech style"]);
}

// dispatchSpeechHTTP picks a wire shape per provider config (never by provider
// name). SpeechInworld is a flat-JSON POST whose response carries base64 audio;
// SpeechOpenAI is a flat-JSON POST whose response body is the raw audio bytes;
// SpeechGemini is an Interactions API POST whose audio sits in steps[];
// SpeechMiniMax is a flat-JSON POST whose reply carries hex audio at data.audio;
// SpeechXAI is a flat-JSON POST whose response body is the raw audio bytes.
// The key travels in the auth headers, never in the URL.
function dispatchSpeechHTTP(
  cfg: ProviderSpec,
  sgCfg: SpeechGenDef,
  request: SpeechRequest,
  baseUrl: string,
): { url: string; body: Record<string, unknown> } {
  const endpoint = sgCfg.genEndpoint || cfg.endpoint || "";
  const url = endpoint.startsWith("http") ? endpoint : baseUrl + endpoint;
  let body: Record<string, unknown>;
  switch (sgCfg.wireShape) {
    case "SpeechOpenAI":
      body = buildOpenAISpeechBody(request, sgCfg.requestedOutputFormat);
      break;
    case "SpeechGemini":
      body = buildGeminiSpeechBody(request);
      break;
    case "SpeechMiniMax":
      body = buildMiniMaxSpeechBody(request);
      break;
    case "SpeechXAI":
      body = buildXAISpeechBody(request, sgCfg.requestedOutputFormat);
      break;
    case "SpeechInworld":
      body = buildInworldSpeechBody(request, sgCfg.requestedOutputFormat);
      break;
    default: {
      const _exhaustive: never = sgCfg.wireShape;
      throw new APIError({ provider: cfg.name, statusCode: 0, message: `speech: unsupported wire shape ${String(_exhaustive)}` });
    }
  }
  return { url, body };
}

// validateSpeechInputs checks the request on its own, before the provider
// config is read (BUG-091). The messages are the same in every SDK.
function validateSpeechInputs(request: SpeechRequest): void {
  const speakers = request.speakers ?? [];
  const lines = request.lines ?? [];
  if (lines.length === 0 && !request.text) {
    throw new ValidationError("text", "required for speech generation");
  }
  if (lines.length > 0 && request.text) {
    throw new ValidationError("text", "must be empty when lines are set");
  }
  if (speakers.length === 0) {
    if (!request.voice) {
      throw new ValidationError("voice", "required for speech generation");
    }
  } else {
    if (request.voice) {
      throw new ValidationError("voice", "cannot be set together with speakers");
    }
    if (request.style) {
      throw new ValidationError(
        "style",
        "cannot be set together with speakers; style each line instead",
      );
    }
    if (lines.length === 0) {
      throw new ValidationError("lines", "required when speakers are set");
    }
  }
  for (const line of lines) {
    if (!speakers.some((s) => s.name === line.speaker)) {
      throw new ValidationError("lines", `${line.speaker} is not a declared speaker`);
    }
  }
}

// validateSpeechModel checks the request against what the config's body can
// carry and the model's stated speaker and style facts (BUG-091). An unknown
// model fact sends the request; a stated speaker count of 1 or one that does
// not match blocks it (decision 009, HANDOFF-099). A stated-false style blocks
// only on a config that ignores the option (ADR-102 MPT-006 G6). An unlisted
// model (undefined) has no facts, so only the config checks run (ADR-102
// MPT-001). Exported for tests only; the package barrel does not re-export it.
export function validateSpeechModel(
  request: SpeechRequest,
  cfg: SpeechGenDef,
  model: SpeechModelDef | undefined,
): void {
  const name = model?.modelId ?? request.model;
  const maxSpeakers = model?.maxSpeakers;
  const speakers = request.speakers ?? [];
  if (speakers.length > 0) {
    if (!cfg.multiSpeaker || maxSpeakers === 1) {
      throw new ValidationError(
        "speakers",
        `${name} does not support multiple speakers`,
      );
    }
    if (maxSpeakers !== undefined && speakers.length !== maxSpeakers) {
      throw new ValidationError(
        "speakers",
        `exactly ${maxSpeakers} speakers are required, got ${speakers.length}`,
      );
    }
  }
  const styledLine = (request.lines ?? []).some((l) => !!l.style);
  const styled = !!request.style || styledLine;
  const style = model?.supportsSpeechStyle;
  if (
    styled &&
    (!cfg.carriesSpeechStyle ||
      (!!request.style && statedFalseBlocks(cfg.ignoresUnsupported, "Style", style)) ||
      (styledLine && statedFalseBlocks(cfg.ignoresUnsupported, "AddStyledLine", style)))
  ) {
    throw new ValidationError("style", `${name} does not support a speech style`);
  }
}

// buildGeminiSpeechBody assembles the Gemini TTS request body on the
// Interactions API (BUG-091): one user_input turn and an audio response.
// Single voice: one text item and speech_config [{voice}]; a style annotates
// the text item. Multi-speaker: one text item per line, each annotated with
// its speaker and optional style, and speech_config {speakers}. store is
// always false: the Interactions API keeps requests by default.
function buildGeminiSpeechBody(
  request: SpeechRequest,
): Record<string, unknown> {
  const speakers = request.speakers ?? [];
  let content: Record<string, unknown>[];
  let speechConfig: unknown;
  if (speakers.length > 0) {
    content = (request.lines ?? []).map((line) => {
      const meta: Record<string, unknown> = { type: "speech_metadata", speaker: line.speaker };
      if (line.style) meta.style = line.style;
      return { type: "text", text: line.text, annotations: [meta] };
    });
    speechConfig = { speakers: speakers.map((s) => ({ speaker: s.name, voice: s.voice })) };
  } else {
    const item: Record<string, unknown> = { type: "text", text: request.text };
    if (request.style) {
      item.annotations = [{ type: "speech_metadata", style: request.style }];
    }
    content = [item];
    speechConfig = [{ voice: request.voice }];
  }
  return {
    model: request.model,
    input: [{ type: "user_input", content }],
    response_format: { type: "audio" },
    generation_config: { speech_config: speechConfig },
    store: false,
  };
}

// buildOpenAISpeechBody assembles the OpenAI /v1/audio/speech request body.
// response_format is the config's requested output format (HANDOFF-098).
// A style is sent as instructions (BUG-091), which gpt-4o-mini-tts accepts.
function buildOpenAISpeechBody(
  request: SpeechRequest,
  outputFormat: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    input: request.text,
    voice: request.voice,
    response_format: outputFormat,
  };
  if (request.style) body.instructions = request.style;
  return body;
}

// buildInworldSpeechBody assembles the Inworld /tts/v1/voice request body.
// audioEncoding is the config's requested output format (HANDOFF-098); the
// sample rate (22050 -> WAV) and BALANCED delivery are fixed (ADR-049 OQ-5).
function buildInworldSpeechBody(
  request: SpeechRequest,
  outputFormat: string,
): Record<string, unknown> {
  return {
    text: request.text,
    voiceId: request.voice,
    modelId: request.model,
    audioConfig: {
      audioEncoding: outputFormat,
      sampleRateHertz: 22050,
    },
    deliveryMode: "BALANCED",
  };
}

// buildMiniMaxSpeechBody assembles the MiniMax /v1/t2a_v2 request body
// (HANDOFF-094): only the fields the reference marks required. stream,
// output_format (hex) and audio_setting (mp3) take their defaults.
function buildMiniMaxSpeechBody(request: SpeechRequest): Record<string, unknown> {
  return {
    model: request.model,
    text: request.text,
    voice_setting: { voice_id: request.voice },
  };
}

// buildXAISpeechBody assembles the xAI /v1/tts request body (HANDOFF-095).
// The endpoint has no model field. language is always "auto" (llmkit has no
// language option), and with_timestamps is never sent: it switches the reply
// from raw audio bytes to JSON.
// output_format.codec is the config's requested output format (HANDOFF-098).
function buildXAISpeechBody(
  request: SpeechRequest,
  outputFormat: string,
): Record<string, unknown> {
  return {
    text: request.text,
    voice_id: request.voice,
    language: "auto",
    output_format: { codec: outputFormat },
  };
}

// parseSpeechResponse decodes the synthesized audio per the wire shape's audio
// response encoding (ADR-051 OAA-002). "rawBody" (OpenAI, xAI) takes the response
// body verbatim as the audio bytes; "base64Envelope" (Inworld) parses a JSON
// envelope and base64-decodes the audio field; "hexEnvelope" (MiniMax)
// hex-decodes data.audio and raises on a nonzero base_resp. A 2xx body that does not parse
// to audio is a decoding error (HANDOFF-036 A5) — never a silent empty clip.
function parseSpeechResponse(
  providerName: string,
  audioEncoding: string,
  fallbackMime: string,
  body: Uint8Array,
): SpeechResponse {
  let audio: AudioData;
  if (audioEncoding === "rawBody") {
    audio = { mimeType: fallbackMime, bytes: body };
  } else if (audioEncoding === "base64InteractionSteps") {
    audio = parseInteractionStepsAudio(providerName, fallbackMime, body);
  } else if (audioEncoding === "hexEnvelope") {
    audio = parseHexEnvelopeAudio(providerName, fallbackMime, body);
  } else if (audioEncoding === "base64Envelope") {
    // base64Envelope: {"audioContent": "<base64>", "usage": {...}}.
    let root: { audioContent?: unknown };
    try {
      root = JSON.parse(new TextDecoder().decode(body)) as {
        audioContent?: unknown;
      };
    } catch (err) {
      throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: not valid JSON: ${err instanceof Error ? err.message : String(err)}` });
    }
    if (typeof root.audioContent !== "string" || !root.audioContent) {
      throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: missing or empty audioContent` });
    }
    try {
      audio = {
        mimeType: fallbackMime,
        bytes: base64ToBytes(root.audioContent),
      };
    } catch (err) {
      throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: invalid base64 in audioContent: ${err instanceof Error ? err.message : String(err)}` });
    }
  } else {
    throw new APIError({ provider: providerName, statusCode: 0, message: `speech: unsupported audio encoding ${audioEncoding}` });
  }
  return {
    audio,
    usage: {},
  };
}

export interface InteractionItem {
  type?: unknown;
  data?: unknown;
  mime_type?: unknown;
  content?: unknown;
}

// lastInteractionOutputItem returns the last content item of type itemType
// across the model_output steps of a Gemini Interactions API reply, or
// undefined. Steps are matched by type, never by position: a reply may hold
// user_input and thought steps before the model_output step (speech, BUG-091;
// Omni video, HANDOFF-109). Mirror of go/speech.go lastInteractionOutputItem.
export function lastInteractionOutputItem(
  root: { steps?: unknown },
  itemType: string,
): InteractionItem | undefined {
  let last: InteractionItem | undefined;
  const steps = Array.isArray(root.steps) ? (root.steps as InteractionItem[]) : [];
  for (const step of steps) {
    if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
    for (const item of step.content as InteractionItem[]) {
      if (item?.type === itemType) last = item;
    }
  }
  return last;
}

// parseInteractionStepsAudio decodes a Gemini TTS Interactions API reply
// (BUG-091). Google's documented path is
// [.steps[] | select(.type=="model_output") | .content[] | select(.type=="audio")] | last | .data:
// the LAST audio item across the model_output steps wins. Its mime_type is
// used when present, else the model's outputMime. No audio item, or invalid
// base64, is a decoding error (HANDOFF-036 A5).
function parseInteractionStepsAudio(
  providerName: string,
  fallbackMime: string,
  body: Uint8Array,
): AudioData {
  let root: { steps?: unknown };
  try {
    root = JSON.parse(new TextDecoder().decode(body)) as { steps?: unknown };
  } catch (err) {
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: not valid JSON: ${err instanceof Error ? err.message : String(err)}` });
  }
  const last = lastInteractionOutputItem(root, "audio");
  if (typeof last?.data !== "string" || !last.data) {
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: no audio item in steps[model_output].content` });
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(last.data);
  } catch (err) {
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: invalid base64 in audio data: ${err instanceof Error ? err.message : String(err)}` });
  }
  const mimeType =
    typeof last.mime_type === "string" && last.mime_type ? last.mime_type : fallbackMime;
  return { mimeType, bytes };
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// parseHexEnvelopeAudio decodes a MiniMax t2a_v2 reply (HANDOFF-094):
// {"data": {"audio": "<hex>"}, "base_resp": {"status_code", "status_msg"}}.
// MiniMax reports failures in base_resp on an HTTP 200, so a nonzero
// status_code is an APIError carrying status_msg. A success with missing
// audio, or invalid hex, is a decoding error (HANDOFF-036 A5).
function parseHexEnvelopeAudio(
  providerName: string,
  fallbackMime: string,
  body: Uint8Array,
): AudioData {
  let root: {
    data?: { audio?: unknown } | null;
    base_resp?: { status_code?: unknown; status_msg?: unknown };
  };
  try {
    root = JSON.parse(new TextDecoder().decode(body)) as typeof root;
  } catch (err) {
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: not valid JSON: ${err instanceof Error ? err.message : String(err)}` });
  }
  const code = root.base_resp?.status_code;
  if (typeof code === "number" && code !== 0) {
    const msg = typeof root.base_resp?.status_msg === "string" ? root.base_resp.status_msg : "";
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName}: ${msg} (base_resp.status_code ${code})` });
  }
  const hex = root.data?.audio;
  if (typeof hex !== "string" || !hex) {
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: missing or empty data.audio` });
  }
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new APIError({ provider: providerName, statusCode: 200, message: `${providerName} speech response: invalid hex in data.audio` });
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return { mimeType: fallbackMime, bytes };
}
