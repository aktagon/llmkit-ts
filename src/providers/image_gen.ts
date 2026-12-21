// Code generated — DO NOT EDIT.


import type { ProviderName } from "./providers.ts";

/** The inputs a request variant carries (ADR-096). */
export type CarriedInput = "TextOnly" | "WithReferenceImages" | "WithSeedFrame" | "WithLastFrame";
/** Image request shapes: each names one request body (ADR-096). */
export type ImageRequestShape = "InlineParts" | "JSONGenerationsOpenAI" | "MultipartForm" | "JSONInlineRefs" | "JSONGenerations" | "JSONGenerationsInputRefs";

/** One wire request of an image or video config, keyed by the inputs it
 * carries (ADR-096). shape is "" on a video variant; endpoint "" means
 * the provider's main endpoint template. carries lists the carried inputs;
 * a first-and-last-frame variant carries two. */
export interface RequestVariant {
  carries: CarriedInput[];
  shape: ImageRequestShape | "";
  endpoint: string;
}

export type ImageOutputMode = "Base64Inline" | "URLOrBase64";
/** VertexPredictions: Deprecated: no provider returns this shape since
 * 2026-10-15 (Vertex Imagen shut down, BUG-101); removed at the next major. */
export type ImageResponseShape = "GoogleParts" | "DataArrayB64Json" | "VertexPredictions";

export interface ImageModelDef {
  modelId: string;
  label: string;
  aspectRatios: string[];
  imageSizes: string[];
  /** Images llmkit serializes when the wire shape fixes the count
   * (e.g. Grok's single-seed slot); 0 = no llmkit limit, the provider
   * decides volume (BUG-011). */
  maxInputImages: number;
  /** Whether llmkit sends Image Parts for this model (BUG-096); undefined =
   * unknown (decision 009). false rejects them only when the config's
   * ignoresUnsupported lists "Image". */
  supportsImageInput?: boolean;
}

export interface ImageGenDef {
  outputMode: ImageOutputMode;
  /** Response wire family selecting the response parser (BUG-024). */
  responseShape: ImageResponseShape;
  /** Dotted-from-root usage-token paths; empty when unreported. */
  usageInputPath: string;
  usageOutputPath: string;
  usageReasoningPath: string;
  /** Provider-reported cost, in the unit usageCostScale converts; empty when unreported. */
  usageCostPath: string;
  /** data[] entry key that names the image type; empty when the reply names none. */
  mimeTypeField: string;
  /** One request per carried input, TextOnly first (ADR-096). */
  variants: RequestVariant[];
  /** Options this provider silently ignores when the model lacks them, from
   * "Image". Only for these does a model's stated false reject the request. */
  ignoresUnsupported: string[];
  models: ImageModelDef[];
}

const IMAGE_GEN: Partial<Record<ProviderName, ImageGenDef>> = {
  google: {
    outputMode: "Base64Inline",
    responseShape: "GoogleParts",
    usageInputPath: "usageMetadata.promptTokenCount",
    usageOutputPath: "usageMetadata.candidatesTokenCount",
    usageReasoningPath: "usageMetadata.thoughtsTokenCount",
    usageCostPath: "",
    mimeTypeField: "",
    variants: [
      { carries: ["TextOnly"], shape: "InlineParts", endpoint: "" },
      { carries: ["WithReferenceImages"], shape: "InlineParts", endpoint: "" },
    ],
    ignoresUnsupported: [],
    models: [
      {
        modelId: "gemini-3-pro-image",
        label: "Nano Banana Pro",
        aspectRatios: ["16:9", "1:1", "21:9", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16"],
        imageSizes: ["1K", "2K", "4K"],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gemini-nano-banana-2.1",
        label: "Nano Banana 2.1",
        aspectRatios: ["16:9", "1:1", "1:4", "1:8", "21:9", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16"],
        imageSizes: ["1K", "2K", "4K"],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gemini-nano-banana-3",
        label: "Nano Banana 3",
        aspectRatios: ["16:9", "1:1", "1:4", "1:8", "21:9", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16"],
        imageSizes: ["1K", "2K", "4K", "8K"],
        maxInputImages: 0,
        supportsImageInput: true,
      },
    ],
  },
  grok: {
    outputMode: "Base64Inline",
    responseShape: "DataArrayB64Json",
    usageInputPath: "",
    usageOutputPath: "",
    usageReasoningPath: "",
    usageCostPath: "usage.cost_in_usd_ticks",
    mimeTypeField: "mime_type",
    variants: [
      { carries: ["TextOnly"], shape: "JSONInlineRefs", endpoint: "/v1/images/generations" },
      { carries: ["WithReferenceImages"], shape: "JSONInlineRefs", endpoint: "/v1/images/edits" },
    ],
    ignoresUnsupported: [],
    models: [
      {
        modelId: "grok-imagine-image-2.0",
        label: "Grok Imagine Image 2.0",
        aspectRatios: ["16:9", "19.5:9", "1:1", "1:2", "20:9", "21:9", "2:1", "2:3", "3:2", "3:4", "4:3", "9:16", "9:19.5", "9:20", "auto"],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "grok-imagine-image-quality",
        label: "Grok Imagine Quality",
        aspectRatios: ["16:9", "19.5:9", "1:1", "1:2", "20:9", "2:1", "2:3", "3:2", "3:4", "4:3", "9:16", "9:19.5", "9:20", "auto"],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
    ],
  },
  openai: {
    outputMode: "Base64Inline",
    responseShape: "DataArrayB64Json",
    usageInputPath: "usage.input_tokens",
    usageOutputPath: "usage.output_tokens",
    usageReasoningPath: "",
    usageCostPath: "",
    mimeTypeField: "",
    variants: [
      { carries: ["TextOnly"], shape: "JSONGenerationsOpenAI", endpoint: "/v1/images/generations" },
      { carries: ["WithReferenceImages"], shape: "MultipartForm", endpoint: "/v1/images/edits" },
    ],
    ignoresUnsupported: [],
    models: [
      {
        modelId: "gpt-image-1",
        label: "GPT Image 1",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-1-mini",
        label: "GPT Image 1 Mini",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-1.5",
        label: "GPT Image 1.5",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-2",
        label: "GPT Image 2",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-2.5-flare",
        label: "GPT Image 2.5 Flare",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-2.5-sunburst",
        label: "GPT Image 2.5 Sunburst",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-2.6-flare",
        label: "GPT Image 2.6 Flare",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "gpt-image-2.6-sunburst",
        label: "GPT Image 2.6 Sunburst",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
    ],
  },
  openrouter: {
    outputMode: "Base64Inline",
    responseShape: "DataArrayB64Json",
    usageInputPath: "usage.prompt_tokens",
    usageOutputPath: "usage.completion_tokens",
    usageReasoningPath: "",
    usageCostPath: "usage.cost",
    mimeTypeField: "media_type",
    variants: [
      { carries: ["TextOnly"], shape: "JSONGenerations", endpoint: "/v1/images" },
      { carries: ["WithReferenceImages"], shape: "JSONGenerationsInputRefs", endpoint: "/v1/images" },
    ],
    ignoresUnsupported: [],
    models: [
      {
        modelId: "bytedance-seed/seedream-4.5",
        label: "Seedream 4.5",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "bytedance-seed/seedream-5-0-flash",
        label: "Seedream 5.0 Flash",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "google/gemini-2.5-flash-image",
        label: "Nano Banana (Gemini 2.5 Flash Image)",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "google/gemini-3-pro-image",
        label: "Nano Banana Pro (Gemini 3 Pro Image)",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "google/gemini-3.1-flash-image",
        label: "Nano Banana 2 (Gemini 3.1 Flash Image)",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "google/gemini-3.1-flash-lite-image",
        label: "Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "google/gemini-nano-banana-2.1",
        label: "Nano Banana 2.1",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "meta/muse-image",
        label: "Muse Image",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: false,
      },
      {
        modelId: "openai/gpt-5-image",
        label: "GPT-5 Image",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "openai/gpt-5-image-mini",
        label: "GPT-5 Image Mini",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "openai/gpt-5.4-image-2",
        label: "GPT-5.4 Image 2",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "openai/gpt-image-2",
        label: "GPT Image 2",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "openai/gpt-image-2.5-sunburst",
        label: "GPT Image 2.5 Sunburst",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
      {
        modelId: "tencent/hy-image-v3.5-preview",
        label: "Hy Image 3.5 Preview",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: true,
      },
    ],
  },
  recraft: {
    outputMode: "Base64Inline",
    responseShape: "DataArrayB64Json",
    usageInputPath: "",
    usageOutputPath: "",
    usageReasoningPath: "",
    usageCostPath: "",
    mimeTypeField: "",
    variants: [
      { carries: ["TextOnly"], shape: "JSONGenerations", endpoint: "/v1/images/generations" },
    ],
    ignoresUnsupported: [],
    models: [
      {
        modelId: "recraftv3",
        label: "Recraft V3",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: false,
      },
      {
        modelId: "recraftv3_vector",
        label: "Recraft V3 (vector / SVG)",
        aspectRatios: [],
        imageSizes: [],
        maxInputImages: 0,
        supportsImageInput: false,
      },
    ],
  },
};

export function imageGenConfig(provider: ProviderName): ImageGenDef | undefined {
  return IMAGE_GEN[provider];
}
