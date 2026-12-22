// The stream reader Text.stream and Agent.stream share (ADR-111 TRB-001).
//
// It reads a provider's text/event-stream body with the vendored WHATWG
// parser (src/sse/raw.ts), so the SSE spec holds exactly: `data:` with or
// without a space, CR, LF and CRLF line ends, one leading BOM stripped,
// invalid UTF-8 decoded to U+FFFD, and a trailing event with no blank line
// after it discarded (TRB-005).
//
// On top of the parser it adds what llmkit's stream facts declare: the done
// signal (a missing one is StreamError "incomplete" when the stream declares
// one), the error events (an APIError with status 200), the text deltas, and
// either the stream locators or, when the wire shape declares a turn-rebuild
// table, the one-shot body rebuilt from the frames (TRB-004). It bounds the
// bytes fed since the last dispatched event at 16 MiB (TRB-006).

import type { ProviderName, ProviderSpec } from "./providers/providers.ts";
import {
  type StreamDef,
  type TurnRebuildRow,
  streamConfig,
  wireShapeStreamConfig,
  wireShapeStreamFinishReasonPath,
  wireShapeStreamResponseIdPath,
  wireShapeStreamResponseModelPath,
  wireShapeTurnRebuild,
} from "./providers/stream.ts";
import { APIError, StreamError, ValidationError } from "./errors.ts";
import { extractIntPath, extractPath, optIntPath } from "./paths.ts";
import { RawSseParser } from "./sse/raw.ts";
import { TurnRebuilder } from "./turn_rebuild.ts";
import { buildAuthHeaders, buildUrl, requestPath, type SendOptions } from "./request.ts";
import { decodeResponse, setFinishReason } from "./response.ts";
import { sendHTTP, baseUrlOverride } from "./http.ts";
import { apiErrorFromReply } from "./error_reply.ts";
import { writeJson } from "./json_text.ts";
import type { Provider, Response as PromptResponse } from "./types.ts";

/** The cap on bytes fed to the parser since its last dispatched event. */
export const PENDING_LIMIT = 16 * 1024 * 1024;

// The ADR-013 locators a stream reads its finish reason, response id and model
// from (ADR-099 CRF-014). Empty disables a capture.
interface StreamLocators {
  finishReason: string;
  id: string;
  model: string;
}

/** What the reader needs to know about one stream: its facts, its locators,
 * and the turn-rebuild table of its wire shape, if it has one. */
export interface StreamSpec {
  provider: ProviderName;
  stream: StreamDef;
  locators: StreamLocators;
  chatWireShape: string;
  rebuild?: readonly TurnRebuildRow[];
}

// Optional, like the canonical Usage this feeds: a stream reports usage in one
// late frame, and until it arrives neither dimension has been reported.
interface StreamUsage {
  input?: number;
  output?: number;
}

/** What a stream read to its end produced. */
export interface StreamOutcome {
  usage: StreamUsage;
  finishReason: string;
  id: string;
  model: string;
  // The response a final event carried (StreamDef.finalBodyPath); undefined
  // when the stream declares no final events. The finish reason is decoded
  // with it, as a one-shot body is (ADR-099 CRF-007).
  body?: unknown;
  // The one-shot body the turn-rebuild table rebuilt; undefined when the
  // wire shape declares no table.
  rebuilt?: string;
}

/**
 * streamSpec picks the stream facts for a provider under the resolved spec
 * `cfg`. A wire shape that declares its own stream facts (OpenAI Responses:
 * event-typed SSE) outranks the provider's, which describe its default
 * protocol (HANDOFF-087).
 */
export function streamSpec(provider: ProviderName, cfg: ProviderSpec): StreamSpec {
  const shapeStreamCfg = wireShapeStreamConfig(cfg.chatWireShape);
  const stream = shapeStreamCfg ?? streamConfig(provider);
  if (!stream) {
    throw new ValidationError("provider", `streaming not supported: ${provider}`);
  }
  const locators: StreamLocators = shapeStreamCfg
    ? {
        finishReason: wireShapeStreamFinishReasonPath(cfg.chatWireShape),
        id: wireShapeStreamResponseIdPath(cfg.chatWireShape),
        model: wireShapeStreamResponseModelPath(cfg.chatWireShape),
      }
    : {
        finishReason: cfg.streamFinishReasonPath,
        id: cfg.streamResponseIdPath,
        model: cfg.streamResponseModelPath,
      };
  const spec: StreamSpec = { provider, stream, locators, chatWireShape: cfg.chatWireShape };
  const rebuild = wireShapeTurnRebuild(cfg.chatWireShape);
  if (rebuild) spec.rebuild = rebuild;
  return spec;
}

/**
 * openStream posts a chat body as a stream request and returns the reply's
 * body. It sets the stream parameter and, where the provider requires it,
 * the usage opt-in (BUG-028). A non-2xx reply is an APIError.
 */
export async function openStream(
  provider: Provider,
  cfg: ProviderSpec,
  spec: StreamSpec,
  model: string,
  body: Record<string, unknown>,
  contentHeaders: Record<string, string>,
  options: SendOptions,
): Promise<ReadableStream<Uint8Array>> {
  const streamCfg = spec.stream;
  if (streamCfg.param) {
    body[streamCfg.param] = streamCfg.paramValue === "true" ? true : streamCfg.paramValue;
  }
  if (streamCfg.usageOptIn) {
    body.stream_options = { include_usage: true };
  }
  const headers = { ...buildAuthHeaders(provider, cfg), ...contentHeaders };
  const baseUrl = baseUrlOverride(provider) || cfg.baseUrl;
  const endpoint = streamCfg.endpoint
    ? streamCfg.endpoint.replaceAll("{model}", model)
    : requestPath(cfg, model);
  const url = buildUrl(baseUrl + endpoint, provider, cfg);

  const httpResp = await sendHTTP(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: writeJson(body),
    signal: options.signal,
  }, provider.timeoutMs, provider.fetch);

  if (!httpResp.ok) {
    const errText = await httpResp.text();
    throw apiErrorFromReply(cfg, httpResp.status, httpResp.headers, errText);
  }
  if (!httpResp.body) {
    throw new APIError({ provider: cfg.name, statusCode: 0, message: "stream response had no body" });
  }
  return httpResp.body;
}

/**
 * streamResponse turns a finished stream into the Response. A rebuilt body is
 * decoded by the same one-shot decoder Prompt uses, so it carries every usage
 * dimension, created, the finish reason and the providerTurn (TRB-004).
 * Without one, the Response holds the streamed text and what the locators
 * read.
 */
export function streamResponse(
  provider: ProviderName,
  spec: StreamSpec,
  outcome: StreamOutcome,
  text: string,
): PromptResponse {
  if (outcome.rebuilt !== undefined) {
    return decodeResponse(provider, spec.chatWireShape, outcome.rebuilt);
  }
  const result: PromptResponse = {
    parts: text ? [{ text }] : [],
    // Only the two dimensions a stream frame can carry. The other four are
    // not reported on this path — padding them with zeroes claimed four
    // measurements that were never made (ADR-081).
    usage: {
      input: outcome.usage.input,
      output: outcome.usage.output,
    },
  };
  // The same table as the one-shot body (ADR-099 CRF-008). A stream with
  // final events keeps the final body, so a fused value (CRF-007) such as
  // Responses incomplete keeps its detail; any other stream keeps no body,
  // and a fused value decodes to "other".
  if (outcome.finishReason) {
    setFinishReason(result, spec.chatWireShape, outcome.finishReason, outcome.body);
  }
  if (outcome.id) result.id = outcome.id;
  if (outcome.model) result.model = outcome.model;
  result.chatWireShape = spec.chatWireShape;
  return result;
}

// ADR-013: split `event_name:json.path` into its event prefix and JSON path.
// Bare paths return ("", path); empty returns ("", "").
function parseStreamFinishPath(p: string): [string, string] {
  if (!p) return ["", ""];
  const idx = p.indexOf(":");
  if (idx >= 0) return [p.slice(0, idx), p.slice(idx + 1)];
  return ["", p];
}

// readLocator returns the string at a split locator's path in a frame of its
// event, or "" when the frame does not match or carries no value there.
function readLocator([event, path]: [string, string], parsed: unknown, currentEvent: string): string {
  if (!path || (event !== "" && event !== currentEvent)) return "";
  return extractPath(parsed, path);
}

// streamErrorEvent returns the APIError an error event reports, or undefined
// when the frame is not one. An error event with an empty name matches a data
// frame of a stream without event types when its message path holds a value
// (TRB-007). The status is 200: the HTTP reply succeeded and the failure
// arrived in it. Retryable only for a code the stream lists.
function streamErrorEvent(
  provider: string,
  cfg: StreamDef,
  parsed: unknown,
  currentEvent: string,
  data: string,
): APIError | undefined {
  const ev = cfg.errorEvents.find((e) => e.event === currentEvent);
  if (!ev) return undefined;
  const found = extractPath(parsed, ev.messagePath);
  if (ev.event === "" && !found) return undefined;
  const code = extractPath(parsed, ev.codePath);
  return new APIError({
    provider,
    statusCode: 200,
    message: found || data,
    retryable: code !== "" && cfg.retryableErrorCodes.includes(code),
    // The stream's own error code, as Go and Rust report it (ADR-113).
    type: code || undefined,
  });
}

/**
 * readStream reads an SSE body to its done signal or its end. `emit` gets
 * each text delta as it arrives. When `signal` aborts, the parser is aborted
 * and the body reader cancelled, and the read rejects with the abort reason.
 */
export async function readStream(
  body: ReadableStream<Uint8Array>,
  spec: StreamSpec,
  emit: (text: string) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<StreamOutcome> {
  const cfg = spec.stream;
  const locators = spec.locators;
  // Nothing is reported until a usage frame arrives; a 0/0 seed claimed both
  // dimensions were reported before the first byte (ADR-081 AVAIL-001).
  const usage: StreamUsage = {};
  const finishLoc = parseStreamFinishPath(locators.finishReason);
  const idLoc = parseStreamFinishPath(locators.id);
  const modelLoc = parseStreamFinishPath(locators.model);
  let finishReason = "";
  let id = "";
  let model = "";
  let finalBody: unknown;
  const rebuilder = spec.rebuild ? new TurnRebuilder(spec.rebuild) : undefined;
  const declaresDone = cfg.doneSignal !== "" || cfg.doneEvent !== "";

  const parser = new RawSseParser();
  const reader = body.getReader();
  const stop = () => {
    parser.abort();
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", stop, { once: true });
  let pending = 0;
  let done = false;
  try {
    signal?.throwIfAborted();
    while (!done) {
      const { value, done: eof } = await reader.read();
      signal?.throwIfAborted();
      if (eof) {
        parser.finish();
        break;
      }
      pending += value.byteLength;
      const events = parser.feed(value);
      if (events.length > 0) {
        pending = 0;
      } else if (pending > PENDING_LIMIT) {
        stop();
        throw new StreamError("too_large", `more than ${PENDING_LIMIT} bytes without a complete event`);
      }
      for (const ev of events) {
        // The vendored parser names an unnamed event "message"; llmkit's stream
        // facts name it "" (TRB-004).
        const name = ev.event === "message" ? "" : ev.event;
        if (await handleEvent(name, ev.data)) {
          done = true;
          break;
        }
        signal?.throwIfAborted();
      }
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (done) {
    // The rest of the body is not read: the done signal ended the stream.
    stop();
  } else if (declaresDone) {
    throw new StreamError("incomplete", "the stream ended before its done signal");
  }
  const outcome: StreamOutcome = { usage, finishReason, id, model, body: finalBody };
  if (rebuilder) outcome.rebuilt = rebuilder.finish();
  return outcome;

  // handleEvent applies one dispatched event and returns true when it ends
  // the stream.
  async function handleEvent(currentEvent: string, data: string): Promise<boolean> {
    // Data-level done sentinel (e.g., OpenAI [DONE]) is a literal string,
    // not JSON — bail before parsing.
    if (cfg.doneSignal && data === cfg.doneSignal) return true;
    const isDoneEvent = cfg.usesEventTypes && cfg.doneEvent !== "" && currentEvent === cfg.doneEvent;

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return isDoneEvent;
    }
    if (typeof parsed !== "object" || parsed === null) return isDoneEvent;

    // An error event ends the stream with an API error and no Response
    // (TODO.md owner answers 1, 2 and 4; TRB-007).
    const apiErr = streamErrorEvent(spec.provider, cfg, parsed, currentEvent, data);
    if (apiErr) throw apiErr;

    if (rebuilder) {
      // The rebuilt body holds usage, finish reason, id and model; the
      // locators are not read (TRB-004).
      if (!Array.isArray(parsed)) rebuilder.feed(currentEvent, data);
    } else if (cfg.finalEvents.length > 0) {
      // The final event's body holds usage, finish reason, id and model; no
      // other frame is read for them.
      if (cfg.finalEvents.includes(currentEvent)) readFinalBody(parsed);
    } else {
      // ADR-013: capture stream-time finish-reason BEFORE the event-level done
      // break, so a finish locator that names the done event still sees its
      // body. (Anthropic's locator is message_delta:delta.stop_reason.)
      const reason = readLocator(finishLoc, parsed, currentEvent);
      if (reason && reason !== "FINISH_REASON_UNSPECIFIED") finishReason = reason;
      id = readLocator(idLoc, parsed, currentEvent) || id;
      model = readLocator(modelLoc, parsed, currentEvent) || model;
    }

    if (isDoneEvent) return true;

    if (cfg.usesEventTypes) {
      if (currentEvent === cfg.contentEvent) {
        const text = extractPath(parsed, cfg.deltaTextPath);
        if (text) await emit(text);
      }
      // Anthropic's message_delta carries the cumulative input AND output
      // counts; a dimension the frame does not report stays unset.
      if (!rebuilder && cfg.usageEvent && currentEvent === cfg.usageEvent) {
        const input = optIntPath(parsed, cfg.usageInputPath);
        if (input !== undefined) usage.input = input;
        const output = optIntPath(parsed, cfg.usageOutputPath);
        if (output !== undefined) usage.output = output;
      }
    } else {
      const text = extractPath(parsed, cfg.deltaTextPath);
      if (text) await emit(text);
      if (!rebuilder && cfg.usageInputPath) {
        const v = extractIntPath(parsed, cfg.usageInputPath);
        if (v > 0) usage.input = v;
      }
      if (!rebuilder && cfg.usageOutputPath) {
        const v = extractIntPath(parsed, cfg.usageOutputPath);
        if (v > 0) usage.output = v;
      }
    }
    return false;
  }

  // readFinalBody reads usage and the bare stream locators in the response a
  // final event carries, and keeps the body for finish-reason decoding.
  function readFinalBody(parsed: object): void {
    const final = cfg.finalBodyPath ? (parsed as Record<string, unknown>)[cfg.finalBodyPath] : parsed;
    if (typeof final !== "object" || final === null) return;
    finalBody = final;
    const input = optIntPath(final, cfg.usageInputPath);
    if (input !== undefined) usage.input = input;
    const output = optIntPath(final, cfg.usageOutputPath);
    if (output !== undefined) usage.output = output;
    finishReason = readLocator(["", locators.finishReason], final, "") || finishReason;
    id = readLocator(["", locators.id], final, "") || id;
    model = readLocator(["", locators.model], final, "") || model;
  }
}
