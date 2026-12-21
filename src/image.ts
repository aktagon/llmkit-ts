// Image generation runtime — mirror of go/image.go.
//
// Pre-flight validation (model whitelist, aspect ratio, image size,
// reference-image count) runs before any HTTP call. The request's parts
// select a request variant (ADR-096); dispatch switches on that variant's
// request shape, never on provider name.

import { PROVIDERS, type ProviderSpec } from "./providers/providers.ts";
import {
  type ImageGenDef,
  type ImageModelDef,
  type RequestVariant,
  imageGenConfig,
} from "./providers/image_gen.ts";
import { IMAGE_FORMATS, type ImageSignaturePart } from "./providers/image_formats.ts";
import { writeJson } from "./json_text.ts";
import { APIError, ValidationError } from "./errors.ts";
import { checkPartKinds, hasPart } from "./part_kinds.ts";
import { partsCarry, selectRequestVariant } from "./request_variant.ts";
import { sendHTTP, baseUrlOverride } from "./http.ts";
import { extractIntPath, optIntPath } from "./paths.ts";
import { decodeCost } from "./response.ts";
import { buildAuthHeaders } from "./request.ts";
import { firePost, firePre } from "./middleware.ts";
import type { Event, MiddlewareFn } from "./providers/middleware.ts";
import type { Provider, SafetySetting, Usage } from "./types.ts";

export type { MediaRef } from "./structs.ts";
import type { MediaRef } from "./structs.ts";
import { catalogueHint, lookupModel, offList, statedFalseBlocks, withHint } from "./model_lookup.ts";

// Part is declared in ./structs.ts (ADR-100 MSG-005) and re-exported here so
// existing `import { Part } from "./image.ts"` callsites keep working.
export type { Part } from "./structs.ts";
import type { Part } from "./structs.ts";

/**
 * audio constructs an audio-bearing Part from a public URL, for transcription
 * (ADR-048). The URL is submitted to the provider directly as the audio
 * source. Mirror of Go parts.Audio.
 */
export function audio(url: string): Part {
  return { audioUrl: url };
}

/**
 * audioBytes constructs an audio-bearing Part from local bytes, for
 * transcription (ADR-048). mime is the IANA media type (e.g. "audio/mp3"); raw
 * is the undecoded bytes. The runtime uploads them to the provider first to
 * obtain a URL, then submits that. Mirror of Go parts.AudioBytes.
 */
export function audioBytes(mime: string, raw: Uint8Array): Part {
  return { audio: { mimeType: mime, bytes: raw } };
}

export type { ImageData } from "./structs.ts";
import type { ImageData } from "./structs.ts";

/**
 * ImageRequest accepts input in one of two mutually-exclusive forms:
 *  - prompt: terse sugar for the text-only hot path. Internally
 *    desugars to parts: [text(prompt)] before serialisation.
 *  - parts: canonical multimodal sequence; required for editing and
 *    compositional generation where caller-controlled ordering matters.
 *
 * Pre-flight validation requires exactly one of prompt or parts to be
 * set (XOR). Image-typed parts respect the supportsImageInput gate.
 */
export interface ImageRequest {
  model: string;
  prompt?: string;
  parts?: Part[];
}

// ImageResponse is declared in ts/src/structs.ts (ADR-018, API-PDS-002).
// Imported for in-file use AND re-exported so existing
// `import { ImageResponse } from "./image.ts"` callsites keep working
// without touching every importer.
import type { ImageResponse } from "./structs.ts";
export type { ImageResponse };

export interface ImageOptions {
  aspectRatio?: string;
  imageSize?: string;
  includeText?: boolean;
  /** OpenAI gpt-image-* quality enum (low|medium|high|auto). */
  quality?: string;
  /** OpenAI gpt-image-* output MIME format (png|webp|jpeg). */
  outputFormat?: string;
  /** Background treatment, in the provider's own spelling: OpenAI
   * gpt-image-* takes transparent|opaque|auto; Google generateContent takes
   * AUTO|TRANSPARENT|OPAQUE as imageConfig.background (documented for
   * gemini-nano-banana-3). */
  background?: string;
  /** Number of images to generate; wire field `n`. OpenAI + xAI Grok. */
  count?: number | bigint;
  /** PNG mask indicating which pixels to edit (transparent regions replaced).
   * OpenAI gpt-image-* /v1/images/edits only. */
  mask?: MediaRef;
  /**
   * Free-form extras spread into the wire body. Reserved for provider knobs
   * that don't yet have typed chain methods (OpenAI: output_compression,
   * moderation). Knobs covered by typed methods (quality, output_format,
   * background, count) are validated per provider; ExtraFields is not.
   */
  extraFields?: Record<string, unknown>;
  /** Per-category safety thresholds for Google image generation (safetySettings[]).
   * Same wire field as text-gen. ValidationError on non-Google image-gen providers. */
  safetySettings?: SafetySetting[];
  middleware?: MiddlewareFn[];
  signal?: AbortSignal;
  /**
   * Opt-in: populate ImageResponse.raw with the parsed provider response
   * body (ADR-014). Plumbed by the typed-builder's `.raw()` chain method.
   */
  raw?: boolean;
}

// PreparedImage is a validated image call: every pre-flight check has passed
// and the request variant is selected (ADR-106 PRV-006).
interface PreparedImage {
  provider: Provider;
  request: ImageRequest;
  options: ImageOptions;
  cfg: ProviderSpec;
  imgCfg: ImageGenDef;
  model: ImageModelDef | undefined;
  listed: boolean;
  parts: Part[];
  imageCount: number;
  variant: RequestVariant;
}

// ImageWire is the request the terminal POSTs: a JSON body is the exact
// serialized string; the OpenAI edits body is multipart form data.
interface ImageWire {
  url: string;
  headers: Record<string, string>;
  body: string | FormData;
}

export async function generateImage(
  provider: Provider,
  request: ImageRequest,
  options: ImageOptions = {},
): Promise<ImageResponse> {
  const prepared = prepareImage(provider, request, options);
  const { cfg, imgCfg, model, listed, imageCount } = prepared;
  const baseEvent: Event = {
    op: "image_generation",
    phase: "pre",
    provider: provider.name,
    model: request.model,
    modelUnlisted: !listed,
  };
  const veto = firePre(options.middleware, baseEvent);
  if (veto) throw veto;
  const start = performance.now();

  try {
    const wire = buildImageWire(prepared);
    const httpResp = await sendHTTP(wire.url, {
      method: "POST",
      headers: wire.headers,
      body: wire.body,
      signal: options.signal,
    }, provider.timeoutMs);

    const respText = await httpResp.text();
    if (!httpResp.ok) {
      throw new APIError(
        httpResp.status,
        respText,
        httpResp.status === 429 || httpResp.status >= 500,
      );
    }

    const raw = JSON.parse(respText) as unknown;
    // Response parser selected by config shape, never by provider name
    // (BUG-024). imgCfg.usage{Input,Output,Reasoning,Cost}Path are
    // dotted-from-root, image-gen-scoped, and empty when the endpoint does not
    // report that dimension; imageUsage reads them.
    let result: ImageResponse;
    switch (imgCfg.responseShape) {
      case "DataArrayB64Json":
        // OpenAI/xAI/OpenRouter/Recraft data[].b64_json shape. SVG bytes
        // (Recraft vector models) are typed from their bytes inside the parser.
        result = parseImageResponseDataArray(raw, imgCfg.mimeTypeField);
        result.usage = imageUsage(raw, imgCfg, cfg);
        break;
      case "GoogleParts":
        // candidates[].content.parts inline data.
        result = parseImageResponse(raw);
        result.usage = imageUsage(raw, imgCfg, cfg);
        break;
      case "VertexPredictions":
        // No runtime parses VertexPredictions (Vertex Imagen removed, BUG-101).
        throw new APIError(0, `image: unsupported response shape ${imgCfg.responseShape}`, false);
      default: {
        const _exhaustive: never = imgCfg.responseShape;
        throw new APIError(0, `image: unsupported response shape ${String(_exhaustive)}`, false);
      }
    }
    if (options.raw) result.raw = raw;
    firePost(options.middleware, {
      ...baseEvent,
      usage: result.usage,
      duration: performance.now() - start,
    });
    return result;
  } catch (caught) {
    const err = withHint(caught, imageHint(model, options, imageCount));
    firePost(options.middleware, {
      ...baseEvent,
      err: err instanceof Error ? err : new Error(String(err)),
      duration: performance.now() - start,
    });
    throw err;
  }
}

/**
 * previewImageRequest returns the exact JSON body generateImage would POST,
 * after the same validation, with no middleware and no network (ADR-106).
 * A multipart request (OpenAI edits) has no previewable body.
 */
export function previewImageRequest(
  provider: Provider,
  request: ImageRequest,
  options: ImageOptions = {},
): string {
  const { body } = buildImageWire(prepareImage(provider, request, options));
  if (typeof body !== "string") {
    throw new ValidationError("preview", "not available for a multipart request body");
  }
  return body;
}

// prepareImage runs every pre-flight check and selects the request variant.
// It is shared by generateImage and previewImageRequest (ADR-106 PRV-006).
function prepareImage(
  provider: Provider,
  request: ImageRequest,
  options: ImageOptions,
): PreparedImage {
  const cfg = PROVIDERS[provider.name];
  if (!cfg) {
    throw new ValidationError("provider", `unknown: ${provider.name}`);
  }
  if (!provider.apiKey) {
    throw new ValidationError("apiKey", "required");
  }
  if (!request.model) {
    throw new ValidationError("model", "required for image generation");
  }

  const parts = normalizeImageParts(request);
  checkPartKinds("image_generation", parts);

  const imgCfg = imageGenConfig(provider.name);
  if (!imgCfg) {
    throw new ValidationError(
      "provider",
      `${provider.name} does not support image generation`,
    );
  }
  // ADR-102 MPT-001: an unlisted model (undefined) skips the per-model checks.
  const { model, listed } = lookupModel(imgCfg.models, request.model);
  // ADR-102 MPT-006 G5: a listed model's aspect ratios and sizes are hints,
  // not blocks. The provider answers an off-list value.
  const imageCount = parts.filter((p) => hasPart(p, "image")).length;
  validateImageArity(imgCfg, model, imageCount);

  // ADR-096: the request's parts pick the wire request; a config with no
  // variant for those inputs cannot send it.
  const variant = selectRequestVariant(
    provider.name,
    imgCfg.variants,
    partsCarry(imageCount, "WithReferenceImages"),
  );

  // Per-request-shape knob validation. Quality/OutputFormat are OpenAI-only
  // on the wire; Background is OpenAI + Google; Count (n) is OpenAI + xAI +
  // Recraft;
  // Mask rides only the OpenAI multipart edits body. Mirrors go/image.go.
  if (options.mask !== undefined && variant.shape !== "MultipartForm") {
    if (variant.shape === "JSONGenerationsOpenAI") {
      throw new ValidationError(
        "mask",
        "requires at least one image part (edits branch only)",
      );
    }
    throw new ValidationError("mask", `not supported by ${provider.name}`);
  }
  const shape = variant.shape;
  if (shape === "InlineParts") {
    if (options.quality !== undefined)
      throw new ValidationError("quality", `not supported by ${provider.name}`);
    if (options.outputFormat !== undefined)
      throw new ValidationError(
        "output_format",
        `not supported by ${provider.name}`,
      );
    if (options.count !== undefined)
      throw new ValidationError("count", `not supported by ${provider.name}`);
    // background and safetySettings are valid for InlineParts (Google);
    // wired in buildImageBody
  } else if (shape === "JSONInlineRefs") {
    if (options.quality !== undefined)
      throw new ValidationError("quality", `not supported by ${provider.name}`);
    if (options.outputFormat !== undefined)
      throw new ValidationError(
        "output_format",
        `not supported by ${provider.name}`,
      );
    if (options.background !== undefined)
      throw new ValidationError(
        "background",
        `not supported by ${provider.name}`,
      );
    if (options.safetySettings && options.safetySettings.length > 0)
      throw new ValidationError(
        "safety_settings",
        `not supported by ${provider.name}`,
      );
  } else if (shape === "JSONGenerationsOpenAI" || shape === "MultipartForm") {
    if (options.safetySettings && options.safetySettings.length > 0)
      throw new ValidationError(
        "safety_settings",
        `not supported by ${provider.name}`,
      );
  } else if (shape === "JSONGenerations" || shape === "JSONGenerationsInputRefs") {
    // Recraft, OpenRouter. The flat generations body carries only
    // size (-> `size`) and count (-> `n`); aspect_ratio is not a Recraft
    // wire field (it sizes by an explicit WxH `size`), and the gpt-image /
    // safety knobs are OpenAI / Google only. JSONGenerationsInputRefs is the
    // same body plus input_references, so the same knobs apply.
    if (options.aspectRatio !== undefined)
      throw new ValidationError(
        "aspect_ratio",
        `not supported by ${provider.name}; use imageSize (Recraft sizes by WxH)`,
      );
    if (options.quality !== undefined)
      throw new ValidationError("quality", `not supported by ${provider.name}`);
    if (options.outputFormat !== undefined)
      throw new ValidationError(
        "output_format",
        `not supported by ${provider.name}`,
      );
    if (options.background !== undefined)
      throw new ValidationError(
        "background",
        `not supported by ${provider.name}`,
      );
    if (options.safetySettings && options.safetySettings.length > 0)
      throw new ValidationError(
        "safety_settings",
        `not supported by ${provider.name}`,
      );
  } else if (shape === "") {
    // "" is the shape of a video variant, never an image one.
    throw new Error(`image: unsupported request shape ${shape}`);
  } else {
    const _exhaustive: never = shape;
    throw new Error(`image: unsupported request shape ${String(_exhaustive)}`);
  }

  // The last check: every image the request carries has a type from here
  // on, so no request builder falls back to one (HANDOFF-127).
  const typedParts = typedImageParts(parts);
  const typedOptions =
    options.mask === undefined ? options : { ...options, mask: typedImage(options.mask, "mask") };

  return {
    provider,
    request,
    options: typedOptions,
    cfg,
    imgCfg,
    model,
    listed,
    parts: typedParts,
    imageCount,
    variant,
  };
}

// buildImageWire builds the URL, headers and body the terminal sends. The
// JSON body is serialized here, once, so the preview and the send share it.
function buildImageWire(prepared: PreparedImage): ImageWire {
  const { provider, request, options, cfg, parts, variant } = prepared;
  const baseUrl = baseUrlOverride(provider) || cfg.baseUrl;
  const authHeaders = buildAuthHeaders(provider, cfg);

  // URL: base + the variant's endpoint, or the provider's main endpoint
  // template (with {model} substituted) when the endpoint is empty.
  let url: string;
  if (variant.endpoint) {
    url = baseUrl + variant.endpoint;
  } else {
    let endpoint = (cfg.endpoint || "").replaceAll("{model}", request.model);
    if (cfg.authScheme === "QueryParamKey" && cfg.authQueryParam) {
      const sep = endpoint.includes("?") ? "&" : "?";
      endpoint = `${endpoint}${sep}${cfg.authQueryParam}=${encodeURIComponent(provider.apiKey)}`;
    }
    url = baseUrl + endpoint;
  }

  if (variant.shape === "MultipartForm") {
    // FormData sets its own Content-Type.
    return { url, headers: authHeaders, body: buildOpenAIEditFormData(parts, request.model, options) };
  }
  let body: Record<string, unknown>;
  switch (variant.shape) {
    case "JSONGenerationsOpenAI":
      body = buildOpenAIGenBody(parts, request.model, options);
      break;
    case "JSONInlineRefs":
      body = buildXAIBody(parts, request.model, options);
      break;
    case "JSONGenerations":
      body = buildRecraftGenBody(parts, request.model, options);
      break;
    case "JSONGenerationsInputRefs":
      body = buildRecraftGenBody(parts, request.model, options);
      body.input_references = imageURLContentParts(parts);
      break;
    case "InlineParts":
      body = buildImageBody(parts, options);
      break;
    default:
      throw new Error(
        `image request shape "${variant.shape}" has no body builder`,
      );
  }
  return {
    url,
    headers: { ...authHeaders, "content-type": "application/json" },
    body: writeJson(body),
  };
}

/**
 * imageHint names the stated facts of a listed image model the request
 * contradicts, in this order in every SDK: image input, aspect ratio, image
 * size (ADR-102 MPT-008). An unlisted model (undefined) and an unknown fact
 * give none. Exported for tests only; the package barrel does not re-export
 * it.
 */
export function imageHint(
  model: ImageModelDef | undefined,
  options: ImageOptions,
  imageCount: number,
): string {
  if (model === undefined) return "";
  const facts: string[] = [];
  if (imageCount > 0 && model.supportsImageInput === false) facts.push("no image input");
  if (offList(model.aspectRatios, options.aspectRatio)) facts.push(`no aspect ratio ${options.aspectRatio}`);
  if (offList(model.imageSizes, options.imageSize)) facts.push(`no image size ${options.imageSize}`);
  return catalogueHint(model.modelId, facts);
}

// Note: gpt-image-* models always return base64-encoded images via
// `data[i].b64_json` and reject the `response_format` parameter (it
// belonged to the legacy dall-e-* surface). Don't set it.
function buildOpenAIGenBody(
  parts: Part[],
  model: string,
  options: ImageOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    prompt: joinTextParts(parts),
  };
  if (options.imageSize) body.size = options.imageSize;
  if (options.quality) body.quality = options.quality;
  if (options.outputFormat) body.output_format = options.outputFormat;
  if (options.background) body.background = options.background;
  if (options.count !== undefined) body.n = options.count;
  if (options.extraFields) {
    for (const [k, v] of Object.entries(options.extraFields)) body[k] = v;
  }
  return body;
}

function buildOpenAIEditFormData(
  parts: Part[],
  model: string,
  options: ImageOptions,
): FormData {
  const form = new FormData();
  form.append("model", model);
  form.append("prompt", joinTextParts(parts));
  if (options.imageSize) form.append("size", options.imageSize);
  if (options.quality) form.append("quality", options.quality);
  if (options.outputFormat) form.append("output_format", options.outputFormat);
  if (options.background) form.append("background", options.background);
  if (options.count !== undefined) form.append("n", String(options.count));
  if (options.extraFields) {
    for (const [k, v] of Object.entries(options.extraFields)) {
      form.append(k, typeof v === "string" ? v : writeJson(v));
    }
  }
  let idx = 0;
  for (const part of parts) {
    if (hasPart(part, "image")) {
      const mime = part.image.mimeType;
      // Copy bytes into a fresh ArrayBuffer so Blob never sees a SharedArrayBuffer view.
      const buf = new ArrayBuffer(part.image.bytes.byteLength);
      new Uint8Array(buf).set(part.image.bytes);
      form.append(
        "image[]",
        new Blob([buf], { type: mime }),
        `image-${idx}${extFromMime(mime)}`,
      );
      idx++;
    }
  }
  if (options.mask) {
    const mime = options.mask.mimeType;
    const buf = new ArrayBuffer(options.mask.bytes.byteLength);
    new Uint8Array(buf).set(options.mask.bytes);
    form.append("mask", new Blob([buf], { type: mime }), `mask${extFromMime(mime)}`);
  }
  return form;
}

/**
 * buildXAIBody assembles the JSON body for xAI Grok's /v1/images/generations
 * (text only) and /v1/images/edits (with reference images). Text parts join
 * into `prompt`. imageSize maps to `resolution` (xAI's name); aspectRatio
 * maps as-is. response_format=b64_json is forced because xAI defaults to
 * URL. One image part → `image: {url: "data:..."}`; several → `images:
 * [{url: "data:..."}, ...]` in caller order; none → no image field.
 */
function buildXAIBody(
  parts: Part[],
  model: string,
  options: ImageOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    prompt: joinTextParts(parts),
    response_format: "b64_json",
  };
  if (options.aspectRatio) body.aspect_ratio = options.aspectRatio;
  if (options.imageSize) body.resolution = options.imageSize;
  if (options.count !== undefined) body.n = options.count;
  if (options.extraFields) {
    for (const [k, v] of Object.entries(options.extraFields)) body[k] = v;
  }
  const refs: Array<{ url: string }> = [];
  for (const p of parts) {
    if (hasPart(p, "image")) {
      const dataURL = `data:${p.image.mimeType};base64,${bytesToBase64(p.image.bytes)}`;
      refs.push({ url: dataURL });
    }
  }
  if (refs.length === 1) {
    body.image = refs[0];
  } else if (refs.length > 1) {
    body.images = refs;
  }
  return body;
}

/**
 * buildRecraftGenBody assembles the JSON body for Recraft's text-to-image
 * /v1/images/generations endpoint. imageSize maps to `size`; count maps to
 * `n`. response_format is forced to b64_json because Recraft defaults to URL
 * delivery — forcing it keeps the response shape uniform (data[].b64_json).
 * Vector/SVG output is selected by a vector model id (recraftv3_vector), not
 * a body flag, so the body shape is identical for raster and vector. Style
 * and other Recraft-specific knobs ride extraFields.
 */
function buildRecraftGenBody(
  parts: Part[],
  model: string,
  options: ImageOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    prompt: joinTextParts(parts),
    response_format: "b64_json",
  };
  if (options.imageSize) body.size = options.imageSize;
  if (options.count !== undefined) body.n = options.count;
  if (options.extraFields) {
    for (const [k, v] of Object.entries(options.extraFields)) body[k] = v;
  }
  return body;
}

/**
 * imageURLContentParts maps each image part, in caller order, to an
 * OpenRouter ContentPartImage {type:"image_url", image_url:{url}} with the
 * bytes as a base64 data URL (live probe 2026-10-18).
 */
function imageURLContentParts(parts: Part[]): Array<Record<string, unknown>> {
  const refs: Array<Record<string, unknown>> = [];
  for (const p of parts) {
    if (hasPart(p, "image")) refs.push(imageURLContentPart(p.image));
  }
  return refs;
}

/**
 * imageURLContentPart is one OpenRouter ContentPartImage for img, the bytes
 * as a base64 data URL. The video path sends the same item (frame_images,
 * input_references). Exported for video.ts; the package barrel does not
 * re-export it.
 */
export function imageURLContentPart(img: MediaRef): Record<string, unknown> {
  return {
    type: "image_url",
    image_url: { url: `data:${img.mimeType};base64,${bytesToBase64(img.bytes)}` },
  };
}

function joinTextParts(parts: Part[]): string {
  return parts
    .filter((p): p is { text: string } => hasPart(p, "text"))
    .map((p) => p.text)
    .join("\n");
}

/**
 * validateImageArity rejects image parts the model does not take.
 * BUG-096: both limits are llmkit wire facts per model. maxInputImages 0
 * means no llmkit limit; the provider decides volume. A stated-false
 * supportsImageInput blocks only on a config that ignores Image (ADR-102
 * MPT-006 G6). An unlisted model (undefined) has no limits, so the caller's
 * image parts are sent (decision 009).
 */
export function validateImageArity(
  cfg: ImageGenDef,
  model: ImageModelDef | undefined,
  imageCount: number,
): void {
  if (model === undefined) return;
  if (imageCount > 0 && statedFalseBlocks(cfg.ignoresUnsupported, "Image", model.supportsImageInput)) {
    throw new ValidationError("parts", `${model.modelId} takes no image parts`);
  }
  if (model.maxInputImages > 0 && imageCount > model.maxInputImages) {
    throw new ValidationError(
      "parts",
      `${imageCount} image parts exceeds maximum ${model.maxInputImages} for ${model.modelId}`,
    );
  }
}

/**
 * normalizeImageParts enforces the XOR rule and produces the canonical
 * Part[] the rest of the pipeline operates on. When only prompt is set
 * (the text-only sugar path), it synthesises [text(prompt)]. Both empty
 * or both set is a validation error.
 */
function normalizeImageParts(request: ImageRequest): Part[] {
  const hasPrompt = !!request.prompt;
  const hasParts = (request.parts?.length ?? 0) > 0;
  if (hasPrompt && hasParts) {
    throw new ValidationError("parts", "set prompt or parts, not both");
  }
  if (!hasPrompt && !hasParts) {
    throw new ValidationError("prompt", "set either prompt or parts");
  }
  return hasPrompt ? [{ text: request.prompt! }] : (request.parts as Part[]);
}

function buildImageBody(
  parts: Part[],
  options: ImageOptions,
): Record<string, unknown> {
  const wire: Array<Record<string, unknown>> = [];
  for (const p of parts) {
    if (hasPart(p, "image")) {
      wire.push({
        inlineData: {
          mimeType: p.image.mimeType,
          data: bytesToBase64(p.image.bytes),
        },
      });
    } else if (hasPart(p, "text")) {
      wire.push({ text: p.text });
    }
  }

  const modalities = options.includeText ? ["TEXT", "IMAGE"] : ["IMAGE"];
  const generationConfig: Record<string, unknown> = {
    responseModalities: modalities,
  };
  const imgConfig: Record<string, unknown> = {};
  if (options.aspectRatio) imgConfig.aspectRatio = options.aspectRatio;
  if (options.imageSize) imgConfig.imageSize = options.imageSize;
  if (options.background) imgConfig.background = options.background;
  if (Object.keys(imgConfig).length > 0) {
    generationConfig.imageConfig = imgConfig;
  }

  const body: Record<string, unknown> = {
    contents: [{ parts: wire }],
    generationConfig,
  };
  if (options.safetySettings && options.safetySettings.length > 0) {
    body.safetySettings = options.safetySettings.map((s) => ({
      category: s.category,
      threshold: s.threshold,
    }));
  }
  return body;
}

// imageUsage reads the usage of an image reply at the paths the image config
// declares. An empty path leaves that dimension unreported: xAI declares no
// token paths and a cost path, usage.cost_in_usd_ticks.
function imageUsage(raw: unknown, imgCfg: ImageGenDef, cfg: ProviderSpec): Usage {
  return {
    input: optIntPath(raw, imgCfg.usageInputPath),
    output: optIntPath(raw, imgCfg.usageOutputPath),
    reasoning: optIntPath(raw, imgCfg.usageReasoningPath),
    cost: decodeCost(raw, imgCfg.usageCostPath, cfg),
  };
}

// parseImageResponse walks the Google candidates[].content.parts shape. Usage
// is the caller's to fill (imageUsage).
function parseImageResponse(raw: unknown): ImageResponse {
  const { images, text, finishReason, finishMessage } =
    extractGoogleImageParts(raw);
  const out: ImageResponse = { images, text, usage: {} };
  if (finishReason) out.providerFinishReason = finishReason;
  if (finishMessage) out.finishMessage = finishMessage;
  return out;
}

/**
 * parseImageResponseDataArray walks the data[] array shape used by the
 * OpenAI, xAI, OpenRouter and Recraft image APIs:
 *
 *   - data[i].b64_json → bytes (decoded). MimeType is the value at
 *     data[i][mimeTypeField] when the provider's config names that key and
 *     the entry holds it (xAI mime_type, OpenRouter media_type). Otherwise
 *     the type comes from the image's first bytes (imageMimeFromBytes).
 *   - data[i].revised_prompt strings concatenate into text.
 *
 * Usage is the caller's to fill (imageUsage).
 */
function parseImageResponseDataArray(
  raw: unknown,
  mimeTypeField: string,
): ImageResponse {
  const root = raw as { data?: Array<Record<string, unknown>> };
  const images: ImageData[] = [];
  const revised: string[] = [];
  for (const entry of root?.data ?? []) {
    if (typeof entry?.b64_json === "string" && entry.b64_json.length > 0) {
      const bytes = base64ToBytes(entry.b64_json);
      const named = mimeTypeField ? entry[mimeTypeField] : undefined;
      const mime =
        typeof named === "string" && named ? named : imageMimeFromBytes(bytes);
      images.push({ mimeType: mime, bytes });
    }
    if (typeof entry?.revised_prompt === "string" && entry.revised_prompt) {
      revised.push(entry.revised_prompt);
    }
  }
  return {
    images,
    text: revised.join("\n"),
    usage: {},
  };
}

function extractGoogleImageParts(raw: unknown): {
  images: ImageData[];
  text: string;
  finishReason?: string;
  finishMessage?: string;
} {
  const images: ImageData[] = [];
  const textParts: string[] = [];
  const root = raw as {
    candidates?: Array<{
      content?: { parts?: unknown[] };
      finishReason?: string;
      finishMessage?: string;
    }>;
  };
  const candidates = root?.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { images, text: "" };
  }
  const cand = candidates[0];
  const finishReason =
    typeof cand?.finishReason === "string" ? cand.finishReason : undefined;
  const finishMessage =
    typeof cand?.finishMessage === "string" ? cand.finishMessage : undefined;
  const parts = cand?.content?.parts;
  if (!Array.isArray(parts)) {
    return { images, text: "", finishReason, finishMessage };
  }

  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    const inline = p.inlineData as
      | { mimeType?: string; data?: string }
      | undefined;
    if (inline && typeof inline.data === "string") {
      images.push({
        mimeType: inline.mimeType ?? "",
        bytes: base64ToBytes(inline.data),
      });
    }
    if (typeof p.text === "string" && p.text !== "") {
      textParts.push(p.text);
    }
  }
  return { images, text: textParts.join(""), finishReason, finishMessage };
}

/**
 * looksLikeSVG reports whether the decoded image bytes are an SVG document.
 * SVG is XML text starting (after optional whitespace) with an XML prolog
 * (<?xml) or the root <svg element. Used to label vector-model output
 * (Recraft) correctly when the provider does not echo a mime type.
 */
function looksLikeSVG(data: Uint8Array): boolean {
  let s = "";
  for (let i = 0; i < Math.min(data.length, 64); i++) {
    s += String.fromCharCode(data[i]!);
  }
  s = s.replace(/^[\s﻿]+/, "");
  return s.startsWith("<?xml") || s.startsWith("<svg");
}

/**
 * imageTypeFromBytes names an image's media type from its first bytes, by
 * the generated image format table: a format matches when every part of any
 * one of its signatures matches. SVG has no signature and is matched as text
 * after the table. It returns "" when no format matches.
 */
function imageTypeFromBytes(data: Uint8Array): string {
  for (const format of IMAGE_FORMATS) {
    for (const signature of format.signatures) {
      if (matchesImageSignature(data, signature)) return format.mediaType;
    }
  }
  if (looksLikeSVG(data)) return "image/svg+xml";
  return "";
}

function matchesImageSignature(
  data: Uint8Array,
  signature: readonly ImageSignaturePart[],
): boolean {
  return signature.every(
    (part) =>
      data.length >= part.offset + part.bytes.length &&
      part.bytes.every((b, i) => data[part.offset + i] === b),
  );
}

/**
 * imageMimeFromBytes names the type of an image the provider's reply did not
 * label, from its first bytes. Bytes that match no format are reported as
 * application/octet-stream; the parser does not guess a type (BUG-124).
 */
export function imageMimeFromBytes(data: Uint8Array): string {
  return imageTypeFromBytes(data) || "application/octet-stream";
}

/**
 * extFromMime is the file extension of an image type, by the generated image
 * format table; ".bin" for a type no format lists. Exported for tests only;
 * the package barrel does not re-export it.
 */
export function extFromMime(mime: string): string {
  for (const format of IMAGE_FORMATS) {
    if (format.mediaType === mime || format.aliases.includes(mime)) {
      return format.extension;
    }
  }
  return ".bin";
}

/**
 * UNTYPED_IMAGE_MESSAGE is the validation error for an image that states no
 * type and whose bytes match no image format. The same text in every SDK.
 */
export const UNTYPED_IMAGE_MESSAGE =
  "the image states no MIME type and its bytes match no known image format; set the image's MIME type";

/**
 * typedImage returns img with its type set. A stated type always wins; an
 * image that states none is typed from its bytes. When no format matches,
 * the request stops here with a validation error naming field. The caller's
 * image is not changed. Exported for video.ts; the package barrel does not
 * re-export it.
 */
export function typedImage(img: MediaRef, field: string): MediaRef {
  if (img.mimeType) return img;
  const mime = imageTypeFromBytes(img.bytes);
  if (!mime) throw new ValidationError(field, UNTYPED_IMAGE_MESSAGE);
  return { ...img, mimeType: mime };
}

/**
 * typedImageParts returns parts with every image part typed (typedImage).
 * The caller's array is not changed. `field` names the parts list in the
 * error, e.g. "messages[2].parts". Exported for video.ts and request.ts; the
 * package barrel does not re-export it.
 */
export function typedImageParts(parts: Part[], field = "parts"): Part[] {
  return parts.map((part, i) =>
    hasPart(part, "image") ? { ...part, image: typedImage(part.image, `${field}[${i}]`) } : part,
  );
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)),
    );
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
