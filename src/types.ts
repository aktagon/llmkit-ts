// Public types for the llmkit TS SDK.

import type { ProviderName } from "./providers/providers.ts";

//
// Canonical declarations live at ./structs.ts; these lines keep every
// internal import { Foo } from "./types.ts" working without touching
// every call site.
export type {
  BatchHandle,
  File,
  Message,
  ProviderTurn,
  Request,
  Response,
  SafetySetting,
  ToolCall,
  ToolDefinition,
  ToolResult,
  WireRequest,
} from "./structs.ts";

export interface Provider {
  name: ProviderName;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /**
   * Custom HTTP headers added via Client.addHeader (ADR-052). Merged into
   * every request before the provider auth header and the static required
   * header, so a gateway header (e.g. cf-aig-authorization) rides alongside
   * the provider key without clobbering it.
   */
  headers?: Record<string, string>;
  /** Wait for the next response bytes, in ms (Client.timeout, BUG-062). 0 disables. */
  timeoutMs?: number;
  /**
   * The function that sends this provider's requests (Client.httpClient).
   * Unset means the runtime's global fetch, with a redirect followed only on
   * the origin it came from. A job handle keeps the Provider
   * of the client that returned it, so its polls use the same function. A
   * Provider built by hand, for example to resume a handle from a saved job
   * id, uses the global fetch unless this field is set on it.
   */
  fetch?: FetchFunction;
}

/**
 * FetchFunction sends one HTTP request and resolves with its response. It has
 * the signature of the global fetch, so a caller can route requests through a
 * proxy, a custom certificate authority, mutual TLS or their own tracing. The
 * response body must be a web ReadableStream, as fetch returns. The function
 * must honour init.signal: it carries the client's timeout and the call's own
 * signal. The function applies its own redirect policy, including which
 * headers it sends to the new host.
 */
export type FetchFunction = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Capability names one of the SDK's modelled capabilities. The set mirrors
 *
 *
 * provider wire data. A model lists image_generation, speech_generation,
 * music_generation or video_generation when the provider's image, speech,
 * music or video model list holds it (ADR-102 MPT-010).
 */
export type Capability =
  | "chat_completion"
  | "image_generation"
  | "tool_calling"
  | "file_upload"
  | "batching"
  | "caching"
  | "reasoning"
  | "catalogue"
  | "speech_generation"
  | "music_generation"
  | "video_generation"
  | "transcription";

export const Capabilities = {
  ChatCompletion: "chat_completion",
  ImageGeneration: "image_generation",
  ToolCalling: "tool_calling",
  FileUpload: "file_upload",
  Batching: "batching",
  Caching: "caching",
  Reasoning: "reasoning",
  Catalogue: "catalogue",
  SpeechGeneration: "speech_generation",
  MusicGeneration: "music_generation",
  VideoGeneration: "video_generation",
  Transcription: "transcription",
} as const satisfies Record<string, Capability>;

// Usage is GENERATED from the TokenDimension instances (plus the ADR-027
// cost field) into ./providers/middleware.ts, and re-exported here so the
// hand-written surface keeps one name for it. It used to be redeclared in this
// file, which meant two definitions of one type in one package: the generated
// one gained optional dimensions (ADR-081) while this copy still promised six
// non-optional numbers, and nothing but the typechecker was going to notice.
export type { Usage } from "./providers/middleware.ts";

/** One named speaker of a multi-speaker speech request and its voice (BUG-091). */
export interface SpeechSpeaker {
  name: string;
  voice: string;
}

/** One line of a multi-speaker speech request; style "" means none (BUG-091). */
export interface SpeechLine {
  speaker: string;
  style: string;
  text: string;
}

// Harm category constants
export const HARM_CATEGORY_HARASSMENT = "HARM_CATEGORY_HARASSMENT";
export const HARM_CATEGORY_HATE_SPEECH = "HARM_CATEGORY_HATE_SPEECH";
export const HARM_CATEGORY_SEXUALLY_EXPLICIT =
  "HARM_CATEGORY_SEXUALLY_EXPLICIT";
export const HARM_CATEGORY_DANGEROUS_CONTENT =
  "HARM_CATEGORY_DANGEROUS_CONTENT";
export const HARM_CATEGORY_CIVIC_INTEGRITY = "HARM_CATEGORY_CIVIC_INTEGRITY";

// Harm block threshold constants
export const HARM_BLOCK_THRESHOLD_NONE = "BLOCK_NONE";
export const HARM_BLOCK_THRESHOLD_LOW_AND_ABOVE = "BLOCK_LOW_AND_ABOVE";
export const HARM_BLOCK_THRESHOLD_MEDIUM_AND_ABOVE = "BLOCK_MEDIUM_AND_ABOVE";
export const HARM_BLOCK_THRESHOLD_HIGH_ONLY = "BLOCK_ONLY_HIGH";

export interface Tool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  run: (input: Record<string, unknown>) => string | Promise<string>;
}
