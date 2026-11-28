// Code generated — DO NOT EDIT.


import type { ProviderName } from "./providers.ts";

export interface StreamDef {
  endpoint: string;
  param: string;
  paramValue: string;
  deltaTextPath: string;
  doneSignal: string;
  usesEventTypes: boolean;
  contentEvent: string;
  doneEvent: string;
  usageEvent: string;
  usageInputPath: string;
  usageOutputPath: string;
  usageOptIn: boolean;
  /** Events that end a successful stream with the whole response at
   * finalBodyPath; usage and the stream locators are read in that body. */
  finalEvents: readonly string[];
  finalBodyPath: string;
  /** Events that end the stream in failure, and the codes on them that make
   * the API error retryable. */
  errorEvents: readonly StreamErrorEventDef[];
  retryableErrorCodes: readonly string[];
}

/** An SSE event that ends a stream in failure, with the paths to its error
 * code and message in the event's data frame. */
export interface StreamErrorEventDef {
  event: string;
  codePath: string;
  messagePath: string;
}

const STREAMS: Partial<Record<ProviderName, StreamDef>> = {
  ai21: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  anthropic: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "delta.text",
    doneSignal: "message_stop",
    usesEventTypes: true,
    contentEvent: "content_block_delta",
    doneEvent: "message_stop",
    usageEvent: "message_delta",
    usageInputPath: "usage.input_tokens",
    usageOutputPath: "usage.output_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  azure: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  cerebras: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  cohere: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  deepseek: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  doubao: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  ernie: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  fireworks: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  google: {
    endpoint: "/v1beta/models/{model}:streamGenerateContent?alt=sse",
    param: "",
    paramValue: "",
    deltaTextPath: "candidates[0].content.parts[0].text",
    doneSignal: "",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usageMetadata.promptTokenCount",
    usageOutputPath: "usageMetadata.candidatesTokenCount",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  grok: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  groq: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  jan: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  llamacpp: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  lmstudio: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  minimax: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  mistral: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  moonshot: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  ollama: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  openai: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: true,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  openrouter: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [
      { event: "", codePath: "error.metadata.error_type", messagePath: "error.message" },
    ],
    retryableErrorCodes: [],
  },
  perplexity: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  qwen: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  sambanova: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  together: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  vllm: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  workersai: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  yi: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
  zhipu: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "choices[0].delta.content",
    doneSignal: "[DONE]",
    usesEventTypes: false,
    contentEvent: "",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageOptIn: false,
    finalEvents: [],
    finalBodyPath: "",
    errorEvents: [],
    retryableErrorCodes: [],
  },
};

export function streamConfig(provider: ProviderName): StreamDef | undefined {
  return STREAMS[provider];
}

const WIRE_SHAPE_STREAMS: Record<string, StreamDef> = {
  ChatResponsesOpenAI: {
    endpoint: "",
    param: "stream",
    paramValue: "true",
    deltaTextPath: "delta",
    doneSignal: "",
    usesEventTypes: true,
    contentEvent: "response.output_text.delta",
    doneEvent: "",
    usageEvent: "",
    usageInputPath: "usage.input_tokens",
    usageOutputPath: "usage.output_tokens",
    usageOptIn: false,
    finalEvents: ["response.completed", "response.incomplete"],
    finalBodyPath: "response",
    errorEvents: [
      { event: "error", codePath: "code", messagePath: "message" },
      { event: "response.failed", codePath: "response.error.code", messagePath: "response.error.message" },
    ],
    retryableErrorCodes: ["rate_limit_exceeded", "server_error"],
  },
};

const WIRE_SHAPE_STREAM_FINISH_REASON_PATHS: Record<string, string> = {
  ChatResponsesOpenAI: "status",
};

/** The streaming config a chat wire shape declares for every provider that
 * selects it, or undefined when the provider's streamConfig holds. */
export function wireShapeStreamConfig(chatWireShape: string): StreamDef | undefined {
  return WIRE_SHAPE_STREAMS[chatWireShape];
}

/** The ADR-013 stream finish locator read with wireShapeStreamConfig. */
export function wireShapeStreamFinishReasonPath(chatWireShape: string): string {
  return WIRE_SHAPE_STREAM_FINISH_REASON_PATHS[chatWireShape] ?? "";
}

const WIRE_SHAPE_STREAM_RESPONSE_ID_PATHS: Record<string, string> = {
  ChatResponsesOpenAI: "id",
};

/** The ADR-013 stream response-id locator read with wireShapeStreamConfig
 * (ADR-099 CRF-014). */
export function wireShapeStreamResponseIdPath(chatWireShape: string): string {
  return WIRE_SHAPE_STREAM_RESPONSE_ID_PATHS[chatWireShape] ?? "";
}

const WIRE_SHAPE_STREAM_RESPONSE_MODEL_PATHS: Record<string, string> = {
  ChatResponsesOpenAI: "model",
};

/** The ADR-013 stream response-model locator read with wireShapeStreamConfig
 * (ADR-099 CRF-014). */
export function wireShapeStreamResponseModelPath(chatWireShape: string): string {
  return WIRE_SHAPE_STREAM_RESPONSE_MODEL_PATHS[chatWireShape] ?? "";
}

/** How a turn-rebuild row writes its source value (TurnRebuildMode). */
export type TurnRebuildMode = "set-once" | "append-string" | "final-body";

/** One row of a wire shape's stream turn-rebuild table (ADR-111): copy one
 * field of a matching SSE frame into the rebuilt one-shot body. */
export interface TurnRebuildRow {
  /** SSE event name the row reads; "" for every data frame. */
  frame: string;
  /** Path to the slot key through the frame's slot array; "" for none. */
  slotKey: string;
  source: string;
  target: string;
  mode: TurnRebuildMode;
  /** JSON text written when no frame set the target; "" for none. */
  default: string;
}

const WIRE_SHAPE_TURN_REBUILDS: Record<string, readonly TurnRebuildRow[]> = {
  ChatOpenAI: [
    { frame: "", slotKey: "", source: "id", target: "id", mode: "set-once", default: "" },
    { frame: "", slotKey: "", source: "model", target: "model", mode: "set-once", default: "" },
    { frame: "", slotKey: "", source: "created", target: "created", mode: "set-once", default: "" },
    { frame: "", slotKey: "", source: "choices[0].delta.role", target: "choices[0].message.role", mode: "set-once", default: "" },
    { frame: "", slotKey: "", source: "choices[0].delta.content", target: "choices[0].message.content", mode: "append-string", default: "null" },
    { frame: "", slotKey: "", source: "choices[0].delta.refusal", target: "choices[0].message.refusal", mode: "append-string", default: "" },
    { frame: "", slotKey: "", source: "choices[0].delta.reasoning", target: "choices[0].message.reasoning", mode: "append-string", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].type", target: "choices[0].message.reasoning_details[].type", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].text", target: "choices[0].message.reasoning_details[].text", mode: "append-string", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].summary", target: "choices[0].message.reasoning_details[].summary", mode: "append-string", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].data", target: "choices[0].message.reasoning_details[].data", mode: "append-string", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].signature", target: "choices[0].message.reasoning_details[].signature", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].id", target: "choices[0].message.reasoning_details[].id", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].format", target: "choices[0].message.reasoning_details[].format", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.reasoning_details[].index", source: "choices[0].delta.reasoning_details[].index", target: "choices[0].message.reasoning_details[].index", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.tool_calls[].index", source: "choices[0].delta.tool_calls[].id", target: "choices[0].message.tool_calls[].id", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.tool_calls[].index", source: "choices[0].delta.tool_calls[].type", target: "choices[0].message.tool_calls[].type", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.tool_calls[].index", source: "choices[0].delta.tool_calls[].function.name", target: "choices[0].message.tool_calls[].function.name", mode: "set-once", default: "" },
    { frame: "", slotKey: "choices[0].delta.tool_calls[].index", source: "choices[0].delta.tool_calls[].function.arguments", target: "choices[0].message.tool_calls[].function.arguments", mode: "append-string", default: "" },
    { frame: "", slotKey: "", source: "choices[0].finish_reason", target: "choices[0].finish_reason", mode: "set-once", default: "" },
    { frame: "", slotKey: "", source: "usage", target: "usage", mode: "final-body", default: "" },
  ],
};

/** The stream turn-rebuild table a chat wire shape declares, or undefined
 * when its streams are read by the stream locators alone. */
export function wireShapeTurnRebuild(chatWireShape: string): readonly TurnRebuildRow[] | undefined {
  return WIRE_SHAPE_TURN_REBUILDS[chatWireShape];
}
