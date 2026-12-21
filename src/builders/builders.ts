// Code generated — DO NOT EDIT.

// Typed-builder API surface introduced in ADR-009 / plan 016. Phase 2b
// emits skeleton classes + throwing terminals; phase 3 will hand-write a
// subset of terminals against the legacy free-function runtime in sibling
// files (text.ts, image.ts, agent.ts, upload.ts in this directory).
// Phase 4 will move the surface into the main llmkit module once the
// legacy functional API is deleted.

import type { CallOptions, ListCallArgs } from "../call_options.ts";
import type { Capability, FetchFunction, SpeechLine, SpeechSpeaker, Tool } from "../types.ts";
import type { Part } from "../image.ts";
import type { AudioData, File, ImageData, ImageHints, ImageResponse, LiveResult, MediaRef, Message, ModelInfo, MusicHints, MusicResponse, ProviderTurn, Request, Response, SafetySetting, SpeechHints, SpeechResponse, ToolCall, ToolDefinition, ToolResult, TranscriptSegment, TranscriptionResponse, VideoData, VideoHints, VideoResponse, WireRequest } from "../structs.ts";
import type { MiddlewareFn } from "../providers/middleware.ts";
import { batchConfig } from "../providers/batch.ts";
import { cachingConfig } from "../providers/caching.ts";
import { imageGenConfig } from "../providers/image_gen.ts";
import { musicGenConfig } from "../providers/music_gen.ts";
import type { ProviderName } from "../providers/providers.ts";
import { speechGenConfig } from "../providers/speech_gen.ts";
import { transcriptionConfig } from "../providers/transcription_gen.ts";
import { fileUploadConfig } from "../providers/upload.ts";
import { videoGenConfig } from "../providers/video_gen.ts";
import { BatchHandle } from "./batch.ts";
import { VideoHandle } from "./video.ts";
import { TranscriptionHandle } from "./transcription.ts";

// ADR-072 PXP-006: public struct re-exports derived from GeneratedStruct
// (top-level-public data interfaces; handle classes value-exported below).
export type { AudioData, File, ImageData, ImageHints, ImageResponse, LiveResult, MediaRef, Message, ModelInfo, MusicHints, MusicResponse, ProviderTurn, Request, Response, SafetySetting, SpeechHints, SpeechResponse, ToolCall, ToolDefinition, ToolResult, TranscriptSegment, TranscriptionResponse, VideoData, VideoHints, VideoResponse, WireRequest, Tool, Part, MiddlewareFn };
export { BatchHandle, VideoHandle, TranscriptionHandle };

export interface ProviderConfig {
  name: string;
  apiKey: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  /** Wait for the next response bytes, in ms (Client.timeout, BUG-062). 0 disables. */
  timeoutMs?: number;
  /** Sends every provider request of this client (Client.httpClient, ADR-112). Unset means `fetch`. */
  fetch?: FetchFunction;
}

function clone<T extends object>(b: T): T {
  return Object.assign(Object.create(Object.getPrototypeOf(b)), b) as T;
}

/** The defaultSeconds fact of Timeout, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 600000;

import { saveHistory, loadHistory } from "../wire.ts";
import { agentMessages, agentPrompt, agentReset, agentStream, agentUnsavedTurns } from "./agent.ts";
import { textBatch } from "./batch.ts";
import { imageGenerate, imagePreviewRequest } from "./image.ts";
import { musicGenerate, musicPreviewRequest } from "./music.ts";
import { speechGenerate, speechPreviewRequest } from "./speech.ts";
import { textStream } from "./stream.ts";
import { textPrompt, textSetRequest } from "./text.ts";
import { transcriptionSubmit, transcriptionTranscribe } from "./transcription.ts";
import { uploadRun } from "./upload.ts";
import { videoPreviewRequest, videoResume, videoSubmit } from "./video.ts";
import type { AgentState, AgentStream } from "./agent.ts";
import type { TextStream } from "./stream.ts";

import { Models, Providers } from "./catalogue.ts";
import { ModelCache } from "../model_cache.ts";

export class Client {
  provider: ProviderConfig;
  // Client-scoped hook list (ADR-054): addTelemetry appends here so
  // paths without a per-builder middleware seam (the models/catalogue
  // runtime, HANDOFF-036 A3) still fire client hooks.
  /** @internal */ _middleware: MiddlewareFn[] = [];
  // Each provider's live model list, kept for one hour (ADR-102 MPT-005).
  // Sends never read it.
  /** @internal */ _modelCache = new ModelCache();
  text: Text;
  image: Image;
  music: Music;
  speech: Speech;
  transcription: Transcription;
  video: Video;
  agent: Agent;
  upload: Upload;
  models: Models;
  providers: Providers;

  constructor(name: ProviderName, apiKey: string) {
    this.provider = { name, apiKey, timeoutMs: DEFAULT_TIMEOUT_MS };
    this.text = new Text(this);
    this.image = new Image(this);
    this.music = new Music(this);
    this.speech = new Speech(this);
    this.transcription = new Transcription(this);
    this.video = new Video(this);
    this.agent = new Agent(this);
    this.upload = new Upload(this);
    this.models = new Models(this);
    this.providers = new Providers(this);
  }

  /** Attach a custom HTTP header to every request for this client; calls accumulate. Applied before the provider auth header, so a gateway header (e.g. cf-aig-authorization) rides alongside the provider key. Returns the same Client for chaining. */
  addHeader(name: string, value: string): this { (this.provider.headers ??= {})[name] = value; return this; }

  /** Override the provider's default base URL. Required for providers whose default base URL is a template the caller must substitute (e.g. Vertex AI) and to point an OpenAI-compatible provider or gateway at a self-hosted endpoint. Returns the same Client for chaining. */
  baseURL(url: string): this { this.provider.baseUrl = url; return this; }

  /** Set the function that sends every provider request of this client and of every job handle it returns. It has the signature of `fetch` and must return a response whose body is a web stream. The function owns proxy, certificates and redirects. The timeout setting still applies. Returns the same Client for chaining. */
  httpClient(fetchFn: FetchFunction): this { this.provider.fetch = fetchFn; return this; }

  /** Set how long this client waits for the next bytes from the provider, in milliseconds, before the request fails with a timeout error. The wait covers the response headers and every gap between body chunks, so a long healthy stream never times out. 0 disables it. Returns the same Client for chaining. */
  timeout(ms: number): this { this.provider.timeoutMs = ms; return this; }

  /** True iff an explicit request for `cap` will not hard-fail
   *  pre-flight on this client's provider (ADR-030). Gated arms
   *  dispatch the same generated lookups as the strict validation
   *  paths; capabilities with no provider-level gate return true.
   *  Says nothing about per-model or per-option rejections — use
   *  the catalogue's ModelInfo.capabilities for model-level facts.
   *  Sync, no IO. */
  supports(cap: Capability): boolean {
    const name = this.provider.name as ProviderName;
    switch (cap) {
      case "caching":
        return cachingConfig(name) !== undefined;
      case "batching":
        return batchConfig(name) !== undefined;
      case "file_upload":
        return fileUploadConfig(name) !== undefined;
      case "image_generation":
        return imageGenConfig(name) !== undefined;
      case "speech_generation":
        return speechGenConfig(name) !== undefined;
      case "music_generation":
        return musicGenConfig(name) !== undefined;
      case "video_generation":
        return videoGenConfig(name) !== undefined;
      case "transcription":
        return transcriptionConfig(name) !== undefined;
      default:
        return true;
    }
  }
}

export function newClient(name: ProviderName, apiKey: string): Client {
  return new Client(name, apiKey);
}

// === Per-provider factory functions ===
export function ai21(apiKey: string): Client { return new Client("ai21", apiKey); }
export function anthropic(apiKey: string): Client { return new Client("anthropic", apiKey); }
export function assemblyai(apiKey: string): Client { return new Client("assemblyai", apiKey); }
export function azure(apiKey: string): Client { return new Client("azure", apiKey); }
export function bedrock(apiKey: string): Client { return new Client("bedrock", apiKey); }
export function cerebras(apiKey: string): Client { return new Client("cerebras", apiKey); }
export function cohere(apiKey: string): Client { return new Client("cohere", apiKey); }
export function deepseek(apiKey: string): Client { return new Client("deepseek", apiKey); }
export function doubao(apiKey: string): Client { return new Client("doubao", apiKey); }
export function ernie(apiKey: string): Client { return new Client("ernie", apiKey); }
export function fireworks(apiKey: string): Client { return new Client("fireworks", apiKey); }
export function google(apiKey: string): Client { return new Client("google", apiKey); }
export function grok(apiKey: string): Client { return new Client("grok", apiKey); }
export function groq(apiKey: string): Client { return new Client("groq", apiKey); }
export function inworld(apiKey: string): Client { return new Client("inworld", apiKey); }
export function jan(apiKey: string): Client { return new Client("jan", apiKey); }
export function llamacpp(apiKey: string): Client { return new Client("llamacpp", apiKey); }
export function lmstudio(apiKey: string): Client { return new Client("lmstudio", apiKey); }
export function minimax(apiKey: string): Client { return new Client("minimax", apiKey); }
export function mistral(apiKey: string): Client { return new Client("mistral", apiKey); }
export function moonshot(apiKey: string): Client { return new Client("moonshot", apiKey); }
export function ollama(apiKey: string): Client { return new Client("ollama", apiKey); }
export function openai(apiKey: string): Client { return new Client("openai", apiKey); }
export function openrouter(apiKey: string): Client { return new Client("openrouter", apiKey); }
export function perplexity(apiKey: string): Client { return new Client("perplexity", apiKey); }
export function pixverse(apiKey: string): Client { return new Client("pixverse", apiKey); }
export function qwen(apiKey: string): Client { return new Client("qwen", apiKey); }
export function recraft(apiKey: string): Client { return new Client("recraft", apiKey); }
export function sambanova(apiKey: string): Client { return new Client("sambanova", apiKey); }
export function together(apiKey: string): Client { return new Client("together", apiKey); }
export function vertex(apiKey: string): Client { return new Client("vertex", apiKey); }
export function vidu(apiKey: string): Client { return new Client("vidu", apiKey); }
export function vllm(apiKey: string): Client { return new Client("vllm", apiKey); }
export function workersai(apiKey: string): Client { return new Client("workersai", apiKey); }
export function yi(apiKey: string): Client { return new Client("yi", apiKey); }
export function zhipu(apiKey: string): Client { return new Client("zhipu", apiKey); }

// === Text — ChatCompletion builder ===

export class Text {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _cacheTTL?: number;
  /** @internal */ _caching: boolean = false;
  /** @internal */ _files: File[] = [];
  /** @internal */ _frequencyPenalty?: number;
  /** @internal */ _history: Message[] = [];
  /** @internal */ _parts: Part[] = [];
  /** @internal */ _maxTokens?: number | bigint;
  /** @internal */ _model: string = "";
  /** @internal */ _presencePenalty?: number;
  /** @internal */ _protocol: string = "";
  /** @internal */ _raw: boolean = false;
  /** @internal */ _reasoningEffort?: string;
  /** @internal */ _tools: ToolDefinition[] = [];
  /** @internal */ _safetySettings: SafetySetting[] = [];
  /** @internal */ _schema: string = "";
  /** @internal */ _seed?: number | bigint;
  /** @internal */ _stopSequences: string[] = [];
  /** @internal */ _system: string = "";
  /** @internal */ _temperature?: number;
  /** @internal */ _thinkingBudget?: number | bigint;
  /** @internal */ _thinkingType?: string;
  /** @internal */ _topK?: number | bigint;
  /** @internal */ _topP?: number;

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Text { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  /**
   * Sets how long the cache that Caching creates for this call lives.
   * Only resource caching (Google) creates a cache and reads it; without it
   * the provider's default TTL applies. Other providers ignore it. The TTL
   * is a positive whole number of seconds; any other value fails the call
   * with a validation error on the TTL.
   */
  cacheTTL(seconds: number): Text { const out = clone(this); out._cacheTTL = seconds; return out; }
  caching(): Text { const out = clone(this); out._caching = true; return out; }
  file(id: string): Text { const out = clone(this); out._files = [...out._files, { id, uri: "", name: "", mimeType: "" }]; return out; }  // ordered
  frequencyPenalty(v: number): Text { const out = clone(this); out._frequencyPenalty = v; return out; }
  /**
   * Replaces the conversation history for this call.
   *
   * ADR-085 RSN-005 — a message you author here carries no captured
   * provider payload, so an assistant turn with tool calls is rebuilt from
   * its role, content and tool calls alone, and any reasoning the provider
   * returned with that turn is absent from the next request. To preserve
   * it, pass back the messages this SDK produced rather than
   * reconstructing them by hand.
   */
  history(...msgs: Message[]): Text { const out = clone(this); out._history = msgs; return out; }
  image(mime: string, data: Uint8Array): Text { const out = clone(this); out._parts = [...out._parts, { image: { mimeType: mime, bytes: data } }]; return out; }  // ordered
  maxTokens(n: number | bigint): Text { const out = clone(this); out._maxTokens = n; return out; }
  model(name: string): Text { const out = clone(this); out._model = name; return out; }
  presencePenalty(v: number): Text { const out = clone(this); out._presencePenalty = v; return out; }
  protocol(name: string): Text { const out = clone(this); out._protocol = name; return out; }
  raw(): Text { const out = clone(this); out._raw = true; return out; }
  reasoningEffort(level: string): Text { const out = clone(this); out._reasoningEffort = level; return out; }
  /**
   * Replaces this call's request with req: its model, system prompt,
   * messages, tools, schema and options. It drops what the chain set
   * before it, the text, image and file parts included; a chain method
   * after it changes its own field. The prompt text, when not empty, is
   * a final user turn after req's messages. The send settings (caching
   * and its TTL, middleware, raw) and the protocol are kept.
   */
  request(req: Request): Text { const out = clone(this); textSetRequest(out, req); return out; }
  safetySettings(s: SafetySetting[]): Text { const out = clone(this); out._safetySettings = s; return out; }
  schema(s: string): Text { const out = clone(this); out._schema = s; return out; }
  seed(n: number | bigint): Text { const out = clone(this); out._seed = n; return out; }
  stopSequences(...seqs: string[]): Text { const out = clone(this); out._stopSequences = seqs; return out; }
  system(s: string): Text { const out = clone(this); out._system = s; return out; }
  temperature(t: number): Text { const out = clone(this); out._temperature = t; return out; }
  text(s: string): Text { const out = clone(this); out._parts = [...out._parts, { text: s }]; return out; }  // ordered
  thinkingBudget(n: number | bigint): Text { const out = clone(this); out._thinkingBudget = n; return out; }
  /**
   * Sets the thinking mode: adaptive, enabled, disabled or between_tools.
   * Anthropic sends it as thinking.type, and it wins over the type that
   * ReasoningEffort or ThinkingBudget would send. Which model accepts which
   * mode is the provider's call; an unknown mode fails before send.
   */
  thinkingType(mode: string): Text { const out = clone(this); out._thinkingType = mode; return out; }
  topK(n: number | bigint): Text { const out = clone(this); out._topK = n; return out; }
  topP(v: number): Text { const out = clone(this); out._topP = v; return out; }
  async prompt(msg: string, options?: CallOptions): Promise<Response> {
    return textPrompt(this, msg, options);
  }
  stream(msg: string, options?: CallOptions): TextStream {
    return textStream(this, msg, options);
  }
  batch(...prompts: string[]): Promise<BatchHandle>;
  batch(prompts: string[], options?: CallOptions): Promise<BatchHandle>;
  async batch(...args: ListCallArgs<string>): Promise<BatchHandle> {
    return textBatch(this, ...args);
  }
}

// === Image — ImageGeneration builder ===

export class Image {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _aspectRatio: string = "";
  /** @internal */ _background: string = "";
  /** @internal */ _count?: number | bigint;
  /** @internal */ _parts: Part[] = [];
  /** @internal */ _imageSize: string = "";
  /** @internal */ _includeText: boolean = false;
  /** @internal */ _mask?: MediaRef;
  /** @internal */ _model: string = "";
  /** @internal */ _outputFormat: string = "";
  /** @internal */ _quality: string = "";
  /** @internal */ _raw: boolean = false;
  /** @internal */ _safetySettings: SafetySetting[] = [];
  /** @internal */ _extraFields?: Record<string, unknown> | undefined;

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Image { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  /**
   * Sets the output aspect ratio, such as "16:9". The SDK sends a ratio the
   * model does not list; if the provider rejects it, the error names the
   * catalogue fact. On a video, OpenRouter, Grok, Veo and Gemini Omni send it;
   * for other video providers the SDK rejects it before send.
   */
  aspectRatio(r: string): Image { const out = clone(this); out._aspectRatio = r; return out; }
  background(s: string): Image { const out = clone(this); out._background = s; return out; }
  count(n: number | bigint): Image { const out = clone(this); out._count = n; return out; }
  image(mime: string, data: Uint8Array): Image { const out = clone(this); out._parts = [...out._parts, { image: { mimeType: mime, bytes: data } }]; return out; }  // ordered
  imageSize(s: string): Image { const out = clone(this); out._imageSize = s; return out; }
  includeText(): Image { const out = clone(this); out._includeText = true; return out; }
  mask(mime: string, data: Uint8Array): Image { const out = clone(this); out._mask = { mimeType: mime, bytes: data }; return out; }
  model(name: string): Image { const out = clone(this); out._model = name; return out; }
  outputFormat(s: string): Image { const out = clone(this); out._outputFormat = s; return out; }
  quality(s: string): Image { const out = clone(this); out._quality = s; return out; }
  raw(): Image { const out = clone(this); out._raw = true; return out; }
  safetySettings(s: SafetySetting[]): Image { const out = clone(this); out._safetySettings = s; return out; }
  text(s: string): Image { const out = clone(this); out._parts = [...out._parts, { text: s }]; return out; }  // ordered
  extraFields(extras: Record<string, unknown>): Image { const out = clone(this); out._extraFields = { ...(this._extraFields ?? {}), ...extras }; return out; }
  async generate(msg: string, options?: CallOptions): Promise<ImageResponse> {
    return imageGenerate(this, msg, options);
  }
  previewRequest(msg: string): string {
    return imagePreviewRequest(this, msg);
  }
}

// === Music — MusicGeneration builder ===

export class Music {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _parts: Part[] = [];
  /** @internal */ _model: string = "";
  /** @internal */ _raw: boolean = false;

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Music { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  lyrics(s: string): Music { const out = clone(this); out._parts = [...out._parts, { lyrics: s }]; return out; }  // ordered
  model(name: string): Music { const out = clone(this); out._model = name; return out; }
  raw(): Music { const out = clone(this); out._raw = true; return out; }
  text(s: string): Music { const out = clone(this); out._parts = [...out._parts, { text: s }]; return out; }  // ordered
  async generate(msg: string, options?: CallOptions): Promise<MusicResponse> {
    return musicGenerate(this, msg, options);
  }
  previewRequest(msg: string): string {
    return musicPreviewRequest(this, msg);
  }
}

// === Speech — SpeechGeneration builder ===

export class Speech {
  /** @internal */ client: Client;
  /** @internal */ _lines: SpeechLine[] = [];
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _speakers: SpeechSpeaker[] = [];
  /** @internal */ _model: string = "";
  /** @internal */ _style: string = "";
  /** @internal */ _voice: string = "";

  /** @internal */ constructor(client: Client) { this.client = client; }

  /**
   * Appends a line said by a declared speaker. Lines are spoken in call
   * order. When lines are set, the text passed to Generate must be empty.
   */
  addLine(speaker: string, text: string): Speech { const out = clone(this); out._lines = [...out._lines, { speaker, style: "", text }]; return out; }  // ordered
  addMiddleware(...fns: MiddlewareFn[]): Speech { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  /**
   * Declares a named speaker and its voice for a multi-speaker speech
   * request. Declare exactly 2 speakers, and do not set a Voice with them.
   */
  addSpeaker(name: string, voice: string): Speech { const out = clone(this); out._speakers = [...out._speakers, { name, voice }]; return out; }  // ordered
  /**
   * Appends a line said by a declared speaker in a delivery style, such as
   * "calm and relaxed". Otherwise it works like AddLine.
   */
  addStyledLine(speaker: string, style: string, text: string): Speech { const out = clone(this); out._lines = [...out._lines, { speaker, style, text }]; return out; }  // ordered
  model(name: string): Speech { const out = clone(this); out._model = name; return out; }
  /**
   * Sets the delivery style for a single-voice speech request, such as
   * "cheerful". A model that does not take a style rejects it before send.
   */
  style(s: string): Speech { const out = clone(this); out._style = s; return out; }
  voice(id: string): Speech { const out = clone(this); out._voice = id; return out; }
  async generate(msg: string, options?: CallOptions): Promise<SpeechResponse> {
    return speechGenerate(this, msg, options);
  }
  previewRequest(msg: string): string {
    return speechPreviewRequest(this, msg);
  }
}

// === Transcription — Transcription builder ===

export class Transcription {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _model: string = "";

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Transcription { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  model(name: string): Transcription { const out = clone(this); out._model = name; return out; }
  submit(...audioParts: Part[]): Promise<TranscriptionHandle>;
  submit(audioParts: Part[], options?: CallOptions): Promise<TranscriptionHandle>;
  async submit(...args: ListCallArgs<Part>): Promise<TranscriptionHandle> {
    return transcriptionSubmit(this, ...args);
  }
  transcribe(...audioParts: Part[]): Promise<TranscriptionResponse>;
  transcribe(audioParts: Part[], options?: CallOptions): Promise<TranscriptionResponse>;
  async transcribe(...args: ListCallArgs<Part>): Promise<TranscriptionResponse> {
    return transcriptionTranscribe(this, ...args);
  }
}

// === Video — VideoGeneration builder ===

export class Video {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _referenceImages: MediaRef[] = [];
  /** @internal */ _referenceImageUrls: string[] = [];
  /** @internal */ _aspectRatio: string = "";
  /** @internal */ _audio: boolean | undefined = undefined;
  /** @internal */ _duration: number | bigint = 0;
  /** @internal */ _parts: Part[] = [];
  /** @internal */ _keepStored: boolean = false;
  /** @internal */ _lastFrame?: MediaRef;
  /** @internal */ _model: string = "";
  /** @internal */ _outputURI: string = "";
  /** @internal */ _raw: boolean = false;
  /** @internal */ _resolution: string = "";

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Video { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  /**
   * Appends an asset reference image, such as a person, character or
   * product the video keeps. A model with a stated limit (Veo: 3) rejects
   * more before send. Vertex Veo rejects it together with Image or LastFrame.
   */
  addReferenceImage(mime: string, data: Uint8Array): Video { const out = clone(this); out._referenceImages = [...out._referenceImages, { mimeType: mime, bytes: data }]; return out; }  // ordered
  /**
   * Appends an asset reference image given as an HTTPS URL. The provider
   * fetches it; the SDK sends the URL as is. OpenRouter sends it; for other
   * video providers the SDK rejects it before send. URL references follow
   * the AddReferenceImage references and count toward the same limit.
   */
  addReferenceImageURL(url: string): Video { const out = clone(this); out._referenceImageUrls = [...out._referenceImageUrls, url]; return out; }  // ordered
  /**
   * Sets the output aspect ratio, such as "16:9". The SDK sends a ratio the
   * model does not list; if the provider rejects it, the error names the
   * catalogue fact. On a video, OpenRouter, Grok, Veo and Gemini Omni send it;
   * for other video providers the SDK rejects it before send.
   */
  aspectRatio(r: string): Video { const out = clone(this); out._aspectRatio = r; return out; }
  /**
   * Turns the video's audio track on or off. Unset, the provider default
   * applies. OpenRouter and Vertex Veo send it; for other video providers
   * the SDK rejects it before send.
   */
  audio(on: boolean): Video { const out = clone(this); out._audio = on; return out; }
  /**
   * Sets the video length in whole seconds; 0 means the provider default.
   * OpenRouter, Grok and Veo send it; for other video providers the SDK
   * rejects it before send. The SDK rejects a negative value and sends a
   * value above the model's maximum.
   */
  duration(seconds: number | bigint): Video { const out = clone(this); out._duration = seconds; return out; }
  image(mime: string, data: Uint8Array): Video { const out = clone(this); out._parts = [...out._parts, { image: { mimeType: mime, bytes: data } }]; return out; }  // ordered
  /**
   * Keeps the stored video job after Wait has the video. By default Wait
   * deletes it on providers that store jobs (Gemini Omni). The handle records
   * the choice, so a resumed Wait applies it.
   */
  keepStored(): Video { const out = clone(this); out._keepStored = true; return out; }
  /**
   * Sets the final frame a video ends on. Send it with a first frame (Image)
   * on a model that takes a last frame; otherwise it is rejected before send.
   */
  lastFrame(mime: string, data: Uint8Array): Video { const out = clone(this); out._lastFrame = { mimeType: mime, bytes: data }; return out; }
  model(name: string): Video { const out = clone(this); out._model = name; return out; }
  outputURI(uri: string): Video { const out = clone(this); out._outputURI = uri; return out; }
  raw(): Video { const out = clone(this); out._raw = true; return out; }
  /**
   * Sets the video resolution, such as "720p". OpenRouter, Grok, Veo and
   * Gemini Omni send it; for other video providers the SDK rejects it before
   * send. The SDK sends a resolution the model does not list; if the provider
   * rejects it, the error names the catalogue fact.
   */
  resolution(r: string): Video { const out = clone(this); out._resolution = r; return out; }
  text(s: string): Video { const out = clone(this); out._parts = [...out._parts, { text: s }]; return out; }  // ordered
  async submit(msg: string, options?: CallOptions): Promise<VideoHandle> {
    return videoSubmit(this, msg, options);
  }
  previewRequest(msg: string): string {
    return videoPreviewRequest(this, msg);
  }
  resume(id: string): VideoHandle {
    return videoResume(this, id);
  }
}

// === Agent — ToolCalling builder ===

export class Agent {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _tools: Tool[] = [];
  /** @internal */ _cacheTTL?: number;
  /** @internal */ _caching: boolean = false;
  /** @internal */ _frequencyPenalty?: number;
  /** @internal */ _history: Message[] = [];
  /** @internal */ _maxTokens?: number | bigint;
  /** @internal */ _maxToolIterations?: number | bigint;
  /** @internal */ _model: string = "";
  /** @internal */ _presencePenalty?: number;
  /** @internal */ _raw: boolean = false;
  /** @internal */ _reasoningEffort?: string;
  /** @internal */ _safetySettings: SafetySetting[] = [];
  /** @internal */ _seed?: number | bigint;
  /** @internal */ _stopSequences: string[] = [];
  /** @internal */ _system: string = "";
  /** @internal */ _temperature?: number;
  /** @internal */ _thinkingBudget?: number | bigint;
  /** @internal */ _thinkingType?: string;
  /** @internal */ _topK?: number | bigint;
  /** @internal */ _topP?: number;
  /** @internal */ _state?: AgentState;

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Agent { const out = clone(this); out._middleware = [...out._middleware, ...fns]; out._state = undefined; return out; }
  addTool(t: Tool): Agent { const out = clone(this); out._tools = [...out._tools, t]; out._state = undefined; return out; }
  /**
   * Sets how long the cache that Caching creates for this call lives.
   * Only resource caching (Google) creates a cache and reads it; without it
   * the provider's default TTL applies. Other providers ignore it. The TTL
   * is a positive whole number of seconds; any other value fails the call
   * with a validation error on the TTL.
   */
  cacheTTL(seconds: number): Agent { const out = clone(this); out._cacheTTL = seconds; out._state = undefined; return out; }
  caching(): Agent { const out = clone(this); out._caching = true; out._state = undefined; return out; }
  frequencyPenalty(v: number): Agent { const out = clone(this); out._frequencyPenalty = v; out._state = undefined; return out; }
  /**
   * Replaces the conversation history for this call.
   *
   * ADR-085 RSN-005 — a message you author here carries no captured
   * provider payload, so an assistant turn with tool calls is rebuilt from
   * its role, content and tool calls alone, and any reasoning the provider
   * returned with that turn is absent from the next request. To preserve
   * it, pass back the messages this SDK produced rather than
   * reconstructing them by hand.
   */
  history(...msgs: Message[]): Agent { const out = clone(this); out._history = msgs; out._state = undefined; return out; }
  maxTokens(n: number | bigint): Agent { const out = clone(this); out._maxTokens = n; out._state = undefined; return out; }
  maxToolIterations(n: number | bigint): Agent { const out = clone(this); out._maxToolIterations = n; out._state = undefined; return out; }
  model(name: string): Agent { const out = clone(this); out._model = name; out._state = undefined; return out; }
  presencePenalty(v: number): Agent { const out = clone(this); out._presencePenalty = v; out._state = undefined; return out; }
  raw(): Agent { const out = clone(this); out._raw = true; out._state = undefined; return out; }
  reasoningEffort(level: string): Agent { const out = clone(this); out._reasoningEffort = level; out._state = undefined; return out; }
  safetySettings(s: SafetySetting[]): Agent { const out = clone(this); out._safetySettings = s; out._state = undefined; return out; }
  seed(n: number | bigint): Agent { const out = clone(this); out._seed = n; out._state = undefined; return out; }
  stopSequences(...seqs: string[]): Agent { const out = clone(this); out._stopSequences = seqs; out._state = undefined; return out; }
  system(s: string): Agent { const out = clone(this); out._system = s; out._state = undefined; return out; }
  temperature(t: number): Agent { const out = clone(this); out._temperature = t; out._state = undefined; return out; }
  thinkingBudget(n: number | bigint): Agent { const out = clone(this); out._thinkingBudget = n; out._state = undefined; return out; }
  /**
   * Sets the thinking mode: adaptive, enabled, disabled or between_tools.
   * Anthropic sends it as thinking.type, and it wins over the type that
   * ReasoningEffort or ThinkingBudget would send. Which model accepts which
   * mode is the provider's call; an unknown mode fails before send.
   */
  thinkingType(mode: string): Agent { const out = clone(this); out._thinkingType = mode; out._state = undefined; return out; }
  topK(n: number | bigint): Agent { const out = clone(this); out._topK = n; out._state = undefined; return out; }
  topP(v: number): Agent { const out = clone(this); out._topP = v; out._state = undefined; return out; }
  get messages(): readonly Message[] { return agentMessages(this); }
  get unsavedTurns(): readonly Message[] { return agentUnsavedTurns(this); }

  save(): string { return saveHistory(this.messages); }

  load(data: string): Agent {
    const out = clone(this);
    out._history = loadHistory(data);
    out._state = undefined;
    return out;
  }
  async prompt(msg: string, options?: CallOptions): Promise<Response> {
    return agentPrompt(this, msg, options);
  }
  stream(msg: string, options?: CallOptions): AgentStream {
    return agentStream(this, msg, options);
  }
  reset(): void {
    return agentReset(this);
  }
}

// === Upload — FileUpload builder ===

export class Upload {
  /** @internal */ client: Client;
  /** @internal */ _middleware: MiddlewareFn[] = [];
  /** @internal */ _bytes: Uint8Array = new Uint8Array(0);
  /** @internal */ _filename: string = "";
  /** @internal */ _mimeType: string = "";
  /** @internal */ _path: string = "";

  /** @internal */ constructor(client: Client) { this.client = client; }

  addMiddleware(...fns: MiddlewareFn[]): Upload { const out = clone(this); out._middleware = [...out._middleware, ...fns]; return out; }
  bytes(data: Uint8Array): Upload { const out = clone(this); out._bytes = data; return out; }
  filename(name: string): Upload { const out = clone(this); out._filename = name; return out; }
  mimeType(mime: string): Upload { const out = clone(this); out._mimeType = mime; return out; }
  path(p: string): Upload { const out = clone(this); out._path = p; return out; }
  async run(options?: CallOptions): Promise<File> {
    return uploadRun(this, options);
  }
}

