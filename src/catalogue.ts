// Code generated — DO NOT EDIT.

// Catalogue data (ADR-019). Compiled-in model slice + per-model capability
// lookup + per-provider live-endpoint config. Walked at runtime by the
// Models / ScopedModels / Providers classes (generated in builders/catalogue.ts)
// and the hand-coded runtime in models.ts / providers.ts.

import type { Capability } from "./types.ts";
import type { ModelInfo } from "./structs.ts";


import { Capabilities } from "./types.ts";

/** Compiled-in catalogue, sorted by (provider, id). The runtime reads its capabilities through ontologyCapabilities. */
export const compiledInModels: ModelInfo[] = [
  { id: "claude-haiku-4-5-20251001", provider: { name: "anthropic", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Claude Haiku 4.5", contextWindow: 200000, maxOutput: 64000 },
  { id: "claude-opus-4-5-20251101", provider: { name: "anthropic", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Claude Opus 4.5", contextWindow: 200000, maxOutput: 64000 },
  { id: "claude-opus-4-6", provider: { name: "anthropic", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Claude Opus 4.6", contextWindow: 1000000, maxOutput: 128000 },
  { id: "claude-opus-4-7", provider: { name: "anthropic", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Claude Opus 4.7", contextWindow: 1000000, maxOutput: 128000 },
  { id: "claude-sonnet-4-5-20250929", provider: { name: "anthropic", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Claude Sonnet 4.5", contextWindow: 1000000, maxOutput: 64000 },
  { id: "claude-sonnet-4-6", provider: { name: "anthropic", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Claude Sonnet 4.6", contextWindow: 1000000, maxOutput: 128000 },
  { id: "gemini-2.5-flash", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning], displayName: "Gemini 2.5 Flash", description: "Stable version of Gemini 2.5 Flash", contextWindow: 1048576, maxOutput: 65536 },
  { id: "gemini-2.5-flash-lite", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling], displayName: "Gemini 2.5 Flash-Lite", description: "Stable version of Gemini 2.5 Flash-Lite", contextWindow: 1048576, maxOutput: 65536 },
  { id: "gemini-2.5-pro", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning], displayName: "Gemini 2.5 Pro", description: "Stable release of Gemini 2.5 Pro", contextWindow: 1048576, maxOutput: 65536 },
  { id: "gemini-3-pro-image", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ImageGeneration], displayName: "Nano Banana Pro", description: "Gemini 3 Pro Image", contextWindow: 65536, maxOutput: 32768 },
  { id: "gemini-3.5-flash-lite", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning], displayName: "Gemini 3.5 Flash-Lite", description: "Stable version of Gemini 3.5 Flash-Lite", contextWindow: 1048576, maxOutput: 65536 },
  { id: "gemini-3.8-flash", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning], displayName: "Gemini 3.8 Flash", description: "Stable version of Gemini 3.8 Flash", contextWindow: 1048576, maxOutput: 65536 },
  { id: "gemini-nano-banana-2.1", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ImageGeneration], displayName: "Nano Banana 2.1", description: "Gemini Nano Banana 2.1", contextWindow: 131072, maxOutput: 32768 },
  { id: "gemini-nano-banana-3", provider: { name: "google", apiKey: "" }, capabilities: [Capabilities.ImageGeneration], displayName: "Nano Banana 3", description: "Gemini Nano Banana 3", contextWindow: 131072, maxOutput: 65536 },
  { id: "gpt-4o", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling] },
  { id: "gpt-4o-mini", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling] },
  { id: "gpt-5", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning] },
  { id: "gpt-image-1", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ImageGeneration] },
  { id: "o1", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.Reasoning] },
  { id: "o3", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning] },
  { id: "o4-mini", provider: { name: "openai", apiKey: "" }, capabilities: [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning] },
];

/** (provider name, model id) -> capabilities — consulted by live-path
 *  parsers to enrich ModelInfo records with capability data the wire
 *  never carries. Unknown pairs return undefined. */
export const ontologyCapabilities: Record<string, Record<string, Capability[]>> = {
  "anthropic": {
    "claude-haiku-4-5-20251001": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "claude-opus-4-5-20251101": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "claude-opus-4-6": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "claude-opus-4-7": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "claude-sonnet-4-5-20250929": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "claude-sonnet-4-6": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
  },
  "google": {
    "gemini-2.5-flash": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
    "gemini-2.5-flash-lite": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "gemini-2.5-pro": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
    "gemini-3-pro-image": [Capabilities.ImageGeneration],
    "gemini-3.5-flash-lite": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
    "gemini-3.8-flash": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
    "gemini-nano-banana-2.1": [Capabilities.ImageGeneration],
    "gemini-nano-banana-3": [Capabilities.ImageGeneration],
  },
  "openai": {
    "gpt-4o": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "gpt-4o-mini": [Capabilities.ChatCompletion, Capabilities.ToolCalling],
    "gpt-5": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
    "gpt-image-1": [Capabilities.ImageGeneration],
    "o1": [Capabilities.ChatCompletion, Capabilities.Reasoning],
    "o3": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
    "o4-mini": [Capabilities.ChatCompletion, Capabilities.ToolCalling, Capabilities.Reasoning],
  },
};

/** Per-provider live-catalogue endpoint config (ADR-019). Providers
 *  without a live endpoint are absent; ScopedModels.list raises
 *  ErrModelsNotSupported for those. */
export interface CatalogueConfig {
  endpoint: string;
  pagination: string;
  cursorParam: string;
  listQuery?: string;
  parserKind: string;
  specUrl?: string;
  specFormat?: string;
}

export const catalogueByProvider: Record<string, CatalogueConfig> = {
  "anthropic": { endpoint: "/v1/models", pagination: "CursorByLastID", cursorParam: "after_id", parserKind: "ParseAnthropicModels", specUrl: "https://github.com/anthropics/anthropic-sdk-typescript/blob/main/api.md", specFormat: "OpenAPI3" },
  "cerebras": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "deepseek": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "fireworks": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "google": { endpoint: "/v1beta/models", pagination: "CursorOpaqueToken", cursorParam: "pageToken", parserKind: "ParseGoogleModels", specUrl: "https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta", specFormat: "GoogleDiscovery" },
  "grok": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "groq": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "jan": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "llamacpp": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "lmstudio": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "mistral": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels", specUrl: "https://raw.githubusercontent.com/mistralai/platform-docs-public/main/openapi.yaml", specFormat: "OpenAPI3" },
  "moonshot": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "ollama": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels", specUrl: "https://raw.githubusercontent.com/ollama/ollama/main/docs/openapi.yaml", specFormat: "OpenAPI3" },
  "openai": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels", specUrl: "https://github.com/openai/openai-openapi/blob/master/openapi.yaml", specFormat: "OpenAPI3" },
  "openrouter": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels", listQuery: "output_modalities=all", specUrl: "https://openrouter.ai/openapi.json", specFormat: "OpenAPI3" },
  "qwen": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
  "together": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels", specUrl: "https://raw.githubusercontent.com/togethercomputer/openapi/main/openapi.yaml", specFormat: "OpenAPI3" },
  "vllm": { endpoint: "/v1/models", pagination: "PaginationNone", cursorParam: "", parserKind: "ParseOpenAICohortModels" },
};
