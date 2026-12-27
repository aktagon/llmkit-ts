// Public package entry point, the only one (ADR-104 PUB-009). It
// re-exports the per-provider factories, `newClient`, the Client, every
// builder type a caller meets through the client, and the handle classes,
// so `import { anthropic } from "@aktagon/llmkit-ts"` reaches the whole API.

export {
  newClient,
  Client,
  BatchHandle,
  ai21,
  anthropic,
  assemblyai,
  azure,
  bedrock,
  cerebras,
  cohere,
  deepseek,
  doubao,
  ernie,
  fireworks,
  google,
  grok,
  groq,
  inworld,
  jan,
  llamacpp,
  lmstudio,
  minimax,
  mistral,
  moonshot,
  ollama,
  openai,
  openrouter,
  perplexity,
  pixverse,
  qwen,
  recraft,
  sambanova,
  together,
  vertex,
  vidu,
  vllm,
  workersai,
  yi,
  zhipu,
} from "./builders/index.ts";
// Client.provider's type (ADR-104 PUB-009).
export type { ProviderConfig } from "./builders/index.ts";

export type {
  Provider,
  Request,
  Response,
  Message,
  Usage,
  File,
  ToolCall,
  ToolResult,
  ProviderTurn,
  SafetySetting,
  ToolDefinition,
  WireRequest,
} from "./types.ts";
// Capability vocabulary (ADR-019 catalogue filter + ADR-030
// Client.supports query).
export { Capabilities } from "./types.ts";
export type { Capability } from "./types.ts";
export { APIError, ValidationError, PollTimeoutError, VideoDeleteError, StreamError } from "./errors.ts";
// StreamError.kind (ADR-111 TRB-006).
export type { APIErrorInit, StreamErrorKind } from "./errors.ts";
// Symmetric response codec (ADR-076): the keyless, IO-free pair that translates
// a provider response body to the canonical Response and back. decodeResponse
// is the same reader the send paths call (SYM-004); encodeResponse is its
// inverse, refusing to fabricate a field whose mapping is one-way (SYM-007).
export { decodeResponse, encodeResponse } from "./response.ts";
// A Response is its assistant turn as ordered parts (HANDOFF-105 F4); these
// read its text and its tool calls from them. toolCallInput parses a tool
// call's argument text, ToolCall.input (HANDOFF-105 F7).
export { responseText, responseToolCalls, toolCallInput } from "./response_parts.ts";
// Request codec (ADR-098): the keyless, IO-free encoder the chat send paths
// share. It returns the path, the content headers and the body; the send path
// adds the base URL, the key and the caller's headers (RQC-006).
export { encodeRequest } from "./request.ts";
// decodeRequest is its inverse for the ChatOpenAI wire shape (RQC-007..013).
export { decodeRequest } from "./request_decode.ts";
// Async-job poll surface (ADR-062 / ADR-063): the normalized JobStatus that
// BatchHandle.poll / TranscriptionHandle.poll return, plus its JobState and
// failure cause. Public because they are what poll() returns (POLL-004).
export type { JobState, JobStatus, JobFailure } from "./job.ts";
export type { JobFailureCode } from "./providers/batch.ts";
// The canonical finish reason (ADR-099 CRF-001): Response.finishReason.
export type { FinishReason } from "./providers/providers.ts";
// The request an API error answers, for a request of a job or file call:
// APIError.step.
export type { CallStep } from "./providers/providers.ts";
export type { Tool } from "./types.ts";
// The per-call options every sending call takes last: `{ signal }` (BUG-064).
export type { CallOptions } from "./call_options.ts";
// The function a caller supplies with Client.httpClient (ADR-112).
export type { FetchFunction } from "./types.ts";
export type {
  ImageResponse,
  ImageData,
  MediaRef,
  Part,
} from "./image.ts";
// Standalone Part constructors for varargs terminals (transcription, ADR-048).
export { audio, audioBytes } from "./image.ts";
// Transcription (speech-to-text, ADR-048): the async handle class and its
// result containers. TranscriptionHandle is the method-bearing promotion of the
// generated value struct (poll loop in builders/transcription.ts).
export { TranscriptionHandle } from "./builders/transcription.ts";
export type {
  TranscriptionResponse,
  TranscriptSegment,
} from "./structs.ts";
export type {
  MusicResponse,
  AudioData,
} from "./music.ts";
export type { SpeechResponse } from "./speech.ts";
// Video generation (ADR-034): the async handle class and its result
// containers, mirroring the other media capabilities so a consumer can name
// the type of `client.video()...submit(...).wait()`.
export { VideoHandle } from "./builders/video.ts";
export type { VideoResponse, VideoData } from "./structs.ts";
// Model catalogue return types (ADR-019): what
// client.models.list() and client.models.provider(...).list() return, so a
// consumer can name the type of a catalogue result at the package boundary.
export type {
  ModelInfo,
  LiveResult,
  ImageHints,
  VideoHints,
  SpeechHints,
  MusicHints,
} from "./structs.ts";
// The errors the catalogue calls throw (ADR-104 PUB-009), so a caller can
// test them with instanceof.
export { ErrModelsNotSupported, ErrModelsUnavailable, ErrModelsScope } from "./models.ts";
// The JSON form every SDK writes for a ModelInfo (ADR-102 MPT-010).
export { modelInfoToJSON } from "./models.ts";
// The value type of LiveResult.errors (ADR-104 PUB-005).
export type { ProviderError } from "./structs.ts";
// Client-reachable types a caller could not name (ADR-104 PUB-001):
// client.models and client.providers (the configured-provider catalogue, not
// the static `providers` roster namespace), client.models.provider(p)'s
// return, Text.stream()'s return, and the poll policy BatchHandle.wait and
// poll take.
// The builder classes are type-only exports: a caller gets each one from the
// client, and their constructors are internal (ADR-104 PUB-001).
export type {
  Text,
  Image,
  Music,
  Speech,
  Transcription,
  Video,
  Agent,
  Upload,
} from "./builders/index.ts";
export type { Models, Providers, ScopedModels } from "./builders/catalogue.ts";
export type { TextStream } from "./builders/stream.ts";
// Agent.stream()'s return and the events it yields (ADR-111 AGS-002).
export type { AgentStream, AgentEvent } from "./builders/agent.ts";
export type { BatchOptions } from "./batch.ts";
// The poll policy VideoHandle.wait and TranscriptionHandle.wait take
// (ADR-104 PUB-009).
export type { VideoWaitOptions } from "./builders/video.ts";
export type { TranscriptionWaitOptions } from "./builders/transcription.ts";
// Provider metadata (ADR-038): the narrow public per-provider catalogue
// (name/envVar/defaultModel/baseUrl) — a projection of provider facts, NOT the
// internal wire/transform spec. Exposed as the static `providers` namespace
// (providers.info(name) / providers.list()), keyless (no client needed — the
// headline use case is "which env var holds the key?", asked before a client
// exists). This replaces the rejected re-export of the full internal registry
// (BUG-012): renaming an internal wire path can never break a consumer.
// providers.knownModels(name) lists the models this SDK version states facts
// for, also keyless (ADR-102 MPT-010).
export * as providers from "./provider_namespace.ts";
export type { ProviderInfo } from "./providers/provider_info.ts";
// Typed provider identity (ADR-040), for consumers annotating providers.parse.
export type { ProviderName } from "./providers/providers.ts";
export { MiddlewareVetoError } from "./middleware.ts";
// Event.op and Event.phase are typed by MiddlewareOp and MiddlewarePhase
// (ADR-104 PUB-003).
export type { Event, MiddlewareFn, MiddlewareOp, MiddlewarePhase } from "./providers/middleware.ts";
// Opt-in telemetry (ADR-054). The value re-export also loads telemetry.ts at
// runtime so its Client.addTelemetry prototype augmentation is installed.
export { buildOTLPTraces, httpExport } from "./telemetry.ts";
export type { Telemetry } from "./telemetry.ts";
export {
  saveHistory,
  loadHistory,
  UnsupportedWireVersionError,
  MissingWireVersionError,
  UnknownWireKeyError,
  MalformedWireDocumentError,
} from "./wire.ts";
export { WIRE_SCHEMA_VERSION } from "./wire_version.ts";
