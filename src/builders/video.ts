// Owns Video.submit translation + the VideoHandle poll loop (ADR-034).
// Mirror of go/video.go + go/video_builder.go.
//
// The typed-builder `submit` method is the only public entry point for
// video submission; the internal videoSubmit helper here holds the runtime.
//
// VideoHandle is promoted from a plain interface (generated structs.ts) to a
// class here so the async-handle API can offer `.wait()` as a method —
// matching Go's `VideoHandle.Wait` value-receiver shape, exactly as
// BatchHandle (ADR-014) does in batch.ts. The class fields (id, provider,
// raw, model, keepStored) preserve the generated value shape, so cross-process
// callers resume a handle with `client.video.model(m).resume(id)`, which
// carries the client's provider; `new VideoHandle(id, provider, raw)` also
// works with a hand-built Provider.

import { PROVIDERS } from "../providers/providers.ts";
import type { CallStep, ProviderSpec } from "../providers/providers.ts";
import {
  type VideoGenDef,
  type VideoModelDef,
  videoGenConfig,
} from "../providers/video_gen.ts";
import { writeJson } from "../json_text.ts";
import { APIError, ValidationError, VideoDeleteError } from "../errors.ts";
import { checkPartKinds, hasPart } from "../part_kinds.ts";
import type { CarriedInput, RequestVariant } from "../providers/image_gen.ts";
import { selectRequestVariant } from "../request_variant.ts";
import { sendHTTP, baseUrlOverride, sameOrigin } from "../http.ts";
import { apiErrorFromReply } from "../error_reply.ts";
import { sleep } from "../job.ts";
import { buildAuthHeaders } from "../request.ts";
import { optIntPath } from "../paths.ts";
import { decodeCost } from "../response.ts";
import { lastInteractionOutputItem } from "../speech.ts";
import { firePost, firePre } from "../middleware.ts";
import type { Event, MiddlewareFn } from "../providers/middleware.ts";
import { imageURLContentPart, typedImage, typedImageParts, type Part } from "../image.ts";
import { catalogueHint, lookupModel, offList, statedFalseBlocks, withHint } from "../model_lookup.ts";
import type { MediaRef } from "../structs.ts";
import type { ProviderName } from "../providers/providers.ts";
import type { CallOptions } from "../call_options.ts";
import type { Provider } from "../types.ts";
import type { VideoData, VideoResponse } from "../structs.ts";
import type { Video } from "./builders.ts";

// Default poll cadence for VideoHandle.wait. xAI documents up-to-several-minute
// generations; the poll loop checks every pollIntervalMs until pollTimeoutMs
// elapses. Both are overridable per call (so tests can run fast); the
// generated-struct value carries no timers.
const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_POLL_TIMEOUT_MS = 10 * 60 * 1000;

export interface VideoWaitOptions {
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  /**
   * Opt-in: populate VideoResponse.raw with the parsed provider poll body
   * (ADR-014). The .raw() chain method sets this on the handle at submit
   * time; cross-process callers can pass it here.
   */
  raw?: boolean;
  /**
   * signal aborts a blocking wait() early: the request in flight stops, or the
   * wait for the next poll ends, and wait() rejects with the abort reason.
   */
  signal?: AbortSignal;
}

export class VideoHandle {
  id: string;
  provider: Provider;
  /** ADR-014: remembered so handle.wait() inherits the .raw() opt-in the
   * user set on the *Video builder that produced the handle. */
  raw: boolean;
  /** The submitted model id, carried so wait() can build a model-templated
   * poll URL (Vertex Veo polls POST /{model}:fetchPredictOperation). Submit
   * sets it from the request; "" for providers whose poll endpoint does not
   * template the model. */
  model: string;
  /** Keeps the provider's stored job after wait() has the video
   * (HANDOFF-109). False (the default) makes wait() delete it on providers
   * that store jobs (Gemini Omni). Submit copies the builder's keepStored()
   * flag; cross-process resume callers set it here. */
  keepStored: boolean;

  constructor(
    id: string,
    provider: Provider,
    raw: boolean = false,
    model: string = "",
    keepStored: boolean = false,
  ) {
    this.id = id;
    this.provider = provider;
    this.raw = raw;
    this.model = model;
    this.keepStored = keepStored;
  }

  /**
   * Polls the provider until the video job reaches a terminal state, then
   * resolves with the finished VideoResponse. A failed or expired job
   * rejects with an Error carrying the provider's error.message. On a
   * provider that stores the job (Gemini Omni) wait() then deletes it unless
   * keepStored is set; a failed delete rejects with a VideoDeleteError that
   * carries the video. Mirror of go/video.go VideoHandle.Wait.
   */
  async wait(options: VideoWaitOptions = {}): Promise<VideoResponse> {
    const cfg = PROVIDERS[this.provider.name];
    if (!cfg) {
      throw new ValidationError("provider", `unknown: ${this.provider.name}`);
    }
    const vgCfg = videoGenConfig(this.provider.name);
    if (!vgCfg) {
      throw new ValidationError(
        "provider",
        `${this.provider.name} does not support video generation`,
      );
    }

    const base = videoBaseUrl(this.provider, cfg, vgCfg);
    let headers = buildAuthHeaders(this.provider, cfg);
    // PixVerse requires the per-request Ai-trace-id header on the poll GET too
    // (not just submit); one trace id per wait() call is sufficient —
    // uniqueness is an anti-cache measure on the generation, and the poll is a
    // read.
    if (vgCfg.wireShape === "VideoPixVerse") {
      headers = { ...headers, "Ai-trace-id": newVideoTraceID() };
    }
    // Poll dispatch has three arms, selected here once before the loop:
    //   - sigV4 (Bedrock): signs the poll GET and carries the handle ARN as a
    //     single percent-encoded path segment (its ':' and '/' must not split
    //     into extra segments).
    //   - vertexPoll (Vertex Veo): the ONLY POST-poll shape — fetches the
    //     operation with a POST to {model}:fetchPredictOperation carrying
    //     {operationName}. The model is templated from the handle; the
    //     operation name goes in the body, not the URL.
    //   - default: the verbatim {id} substitution and a GET with the
    //     provider's auth headers (every other provider).
    //
    // The arms are config-disjoint by design: sigV4 keys off authScheme and
    //
    // (Bedrock is SigV4+VideoBedrock; Vertex is bearer+VideoVertexVeo). sigV4 is
    // matched first so a hypothetical both-true misconfig would poll as SigV4.
    const sigV4 = cfg.authScheme === "SigV4";
    const vertexPoll = vgCfg.wireShape === "VideoVertexVeo";
    let pollUrl: string;
    let vertexPollBody = "";
    if (sigV4) {
      pollUrl =
        base + vgCfg.pollEndpoint.replace("{id}", pathEscapeSegment(this.id));
    } else if (vertexPoll) {
      pollUrl = base + vgCfg.pollEndpoint.replace("{model}", this.model);
      vertexPollBody = writeJson({ operationName: this.id });
    } else {
      pollUrl = videoPollURL(vgCfg.pollEndpoint, base, this.id);
    }
    const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeout = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
    const wantRaw = !!options.raw || this.raw;
    const signal = options.signal;

    const deadline = performance.now() + timeout;
    while (true) {
      if (performance.now() > deadline) {
        throw new APIError({ provider: this.provider.name, statusCode: 0, message: `video poll: timed out waiting for ${this.id}` });
      }
      const respText = sigV4
        ? await sigV4Get(pollUrl, this.provider, cfg, "poll", signal)
        : vertexPoll
          ? await postJsonText(pollUrl, vertexPollBody, headers, this.provider, "poll", signal)
          : await fetchText(pollUrl, headers, this.provider, "poll", signal);
      const raw = JSON.parse(respText) as unknown;
      const result = parseVideoPoll(vgCfg, cfg, raw);
      if (result) {
        // Two-hop providers (vgCfg.fileEndpoint set, e.g. minimax): the
        // terminal poll carried a file reference, not a video URL — resolve it
        // with one more GET before returning.
        let finalResult = vgCfg.fileEndpoint
          ? await resolveVideoFile(base, vgCfg, raw, headers, this.provider, signal)
          : result;
        // Delivery dispatch (VID-005). Download-delivery providers
        // (OpenRouter) returned a temporary fetch URI in VideoData.url; GET it and fill
        // VideoData.bytes (clearing url, per the source-XOR contract). Url-
        // and output-uri-delivery providers leave the url.
        if (vgCfg.outputDelivery === "DeliveryDownload") {
          finalResult = await downloadVideoBytes(
            this.provider,
            cfg,
            pollUrl,
            finalResult,
            signal,
          );
        }
        if (wantRaw) finalResult.raw = raw;
        // A provider that stores the job (Gemini Omni) gets a DELETE once the
        // video is in hand, unless the handle keeps it. A failed delete still
        // hands back the video, on the error (owner, 2026-10-29).
        if (vgCfg.deleteEndpoint !== "" && !this.keepStored) {
          const deleteUrl = videoPollURL(vgCfg.deleteEndpoint, base, this.id);
          try {
            await deleteText(deleteUrl, headers, this.provider, "delete", signal);
          } catch (err) {
            throw new VideoDeleteError(this.id, finalResult, err);
          }
        }
        return finalResult;
      }
      await sleep(interval, signal);
    }
  }
}

/**
 * videoSubmit submits an asynchronous text-to-video job and returns a
 * VideoHandle immediately. Poll the handle with wait(). Pre-flight validation
 * rejects unknown models and unsupported part kinds before any HTTP call.
 * Mirror of go/video.go submitVideo + go/video_builder.go Submit.
 */
export async function videoSubmit(
  b: Video,
  msg: string,
  call?: CallOptions,
): Promise<VideoHandle> {
  const prepared = prepareVideo(b, msg);
  const { provider, cfg, vgCfg, model, listed, imageCount } = prepared;
  const baseEvent: Event = {
    op: "video_generation",
    phase: "pre",
    provider: provider.name,
    model: b._model,
    modelUnlisted: !listed,
  };
  const veto = firePre(b._middleware as MiddlewareFn[], baseEvent);
  if (veto) throw veto;
  const start = performance.now();

  try {
    const wire = buildVideoWire(prepared);
    // Bedrock (SigV4) signs the submit POST; the auth header map
    // does not apply. Region/secret/session come from the AWS env vars.
    const respText =
      cfg.authScheme === "SigV4"
        ? await sigV4PostJson(wire.url, wire.body, provider, cfg, "submit", call?.signal)
        : await postJson(wire.url, wire.body, wire.headers, provider, "submit", call?.signal);
    const requestId = readVideoHandle(cfg.name, respText, vgCfg);
    firePost(b._middleware as MiddlewareFn[], {
      ...baseEvent,
      duration: performance.now() - start,
    });
    return new VideoHandle(requestId, provider, !!b._raw, b._model, b._keepStored);
  } catch (caught) {
    const err = withHint(
      caught,
      videoHint(model, imageCount, b._lastFrame, videoReferenceCount(b), b._duration, b._resolution, b._aspectRatio),
    );
    firePost(b._middleware as MiddlewareFn[], {
      ...baseEvent,
      err: err instanceof Error ? err : new Error(String(err)),
      duration: performance.now() - start,
    });
    throw err;
  }
}

// PreparedVideo is a validated video submit (ADR-106 PRV-006).
interface PreparedVideo {
  b: Video;
  provider: Provider;
  cfg: ProviderSpec;
  vgCfg: VideoGenDef;
  model: VideoModelDef | undefined;
  listed: boolean;
  parts: Part[];
  // lastFrame and referenceImages are the builder's, typed (typedImage).
  lastFrame: MediaRef | undefined;
  referenceImages: MediaRef[];
  imageCount: number;
  variant: RequestVariant;
}

// videoPreviewRequest returns the exact JSON body videoSubmit would POST,
// after the same validation, with no middleware and no network (ADR-106).
export function videoPreviewRequest(b: Video, msg: string): string {
  return buildVideoWire(prepareVideo(b, msg)).body;
}

// videoResume returns the handle for a job submitted earlier, so another
// process can wait on it (ADR-014 cross-process resume). The handle carries
// the client's provider with its key, base URL, headers and timeout, the
// builder's model (Vertex Veo polls a model-templated URL), and its raw and
// keepStored choices, as submit's handle does. It sends nothing. Mirror of
// go/video_builder.go Resume.
export function videoResume(b: Video, id: string): VideoHandle {
  return new VideoHandle(id, videoProvider(b), !!b._raw, b._model, b._keepStored);
}

// videoProvider lowers the client's provider config to the Provider the
// video runtime and the handle use.
function videoProvider(b: Video): Provider {
  const provider: Provider = {
    name: b.client.provider.name as ProviderName,
    apiKey: b.client.provider.apiKey,
    headers: b.client.provider.headers,
    timeoutMs: b.client.provider.timeoutMs,
    fetch: b.client.provider.fetch,
  };
  if (b.client.provider.baseUrl) {
    provider.baseUrl = b.client.provider.baseUrl;
  }
  return provider;
}

// prepareVideo runs every pre-flight check and selects the submit request
// variant; videoSubmit and videoPreviewRequest share it.
function prepareVideo(b: Video, msg: string): PreparedVideo {
  const provider = videoProvider(b);

  // Mirror go/video_builder.go: chain-accumulated parts plus an optional
  // trailing text part from submit(msg).
  const cfg = PROVIDERS[provider.name];
  if (!cfg) {
    throw new ValidationError("provider", `unknown: ${provider.name}`);
  }
  if (!provider.apiKey) {
    throw new ValidationError("apiKey", "required");
  }
  if (!b._model) {
    throw new ValidationError("model", "required for video generation");
  }

  const requestParts: Part[] = msg ? [...b._parts, { text: msg }] : b._parts;
  const parts = normalizeVideoParts(requestParts);

  const vgCfg = videoGenConfig(provider.name);
  if (!vgCfg) {
    throw new ValidationError(
      "provider",
      `${provider.name} does not support video generation`,
    );
  }
  // ADR-102 MPT-001: an unlisted model (undefined) skips the per-model
  // checks; the config checks below still run.
  const { model, listed } = lookupModel(vgCfg.models, b._model);
  validateGeminiOmniInputs(vgCfg, parts, b._lastFrame, videoReferenceCount(b), b._duration);

  checkPartKinds("video_generation", parts);
  parts.forEach((part, i) => {
    if (hasPart(part, "image")) {
      // Image-to-video seed frame (BUG-010): a model that states
      // supportsImageToVideo false rejects it pre-flight only on a config
      // whose provider silently ignores it (ADR-102 MPT-006 G6).
      if (
        model !== undefined &&
        statedFalseBlocks(vgCfg.ignoresUnsupported, "Image", model.supportsImageToVideo)
      ) {
        throw new ValidationError(
          `parts[${i}]`,
          `${b._model} is a text-to-video-only model and does not accept image parts`,
        );
      }
    }
  });
  const imageCount = parts.filter((p) => hasPart(p, "image")).length;
  validateVideoFrames(provider.name, vgCfg, model, imageCount, b);
  validateVideoOptions(
    provider.name,
    vgCfg,
    b._duration,
    b._aspectRatio,
    b._resolution,
    b._audio,
  );
  // ADR-096: the carried inputs select the submit request; a config with no
  // such variant cannot send it.
  const variant = selectRequestVariant(
    provider.name,
    vgCfg.variants,
    videoCarries(imageCount, b._lastFrame, videoReferenceCount(b)),
  );

  // VID-005: output-uri providers (Bedrock Nova Reel) write the video to the
  // caller's own S3 bucket, so the submit MUST carry a destination URI. Reject
  // pre-flight rather than letting the provider 400. Mirror of go/video.go
  // submitVideo.
  if (vgCfg.requiresOutputUri && !b._outputURI) {
    throw new ValidationError(
      "output_uri",
      `${provider.name} requires a caller output S3 URI; set outputURI on the request`,
    );
  }

  // The last check: every image the request carries has a type from here
  // on, so no request builder falls back to one (HANDOFF-127). The builder's
  // own images are not changed.
  const typedParts = typedImageParts(parts);
  const lastFrame =
    b._lastFrame === undefined ? undefined : typedImage(b._lastFrame, "last_frame");
  const referenceImages = b._referenceImages.map((img, i) =>
    typedImage(img, `reference_images[${i}]`),
  );

  return {
    b,
    provider,
    cfg,
    vgCfg,
    model,
    listed,
    parts: typedParts,
    lastFrame,
    referenceImages,
    imageCount,
    variant,
  };
}

// videoHint names the stated facts of a listed video model the request
// contradicts, in this order in every SDK: image-to-video, last frame,
// reference images, maximum duration, resolution, aspect ratio (ADR-102
// MPT-008). An unlisted model (undefined) and an unknown fact give none.
// Mirrors go/video.go.
function videoHint(
  model: VideoModelDef | undefined,
  imageCount: number,
  lastFrame: MediaRef | undefined,
  referenceImages: number,
  durationSeconds: number | bigint,
  resolution: string,
  aspectRatio: string,
): string {
  if (model === undefined) return "";
  const facts: string[] = [];
  if (imageCount > 0 && model.supportsImageToVideo === false) facts.push("no image-to-video");
  if (lastFrame !== undefined && model.supportsLastFrame === false) facts.push("no last frame");
  if (referenceImages > 0 && model.supportsReferenceImages === false) facts.push("no reference images");
  if (model.maxDurationSeconds > 0 && Number(durationSeconds) > model.maxDurationSeconds) {
    facts.push(`at most ${model.maxDurationSeconds} seconds`);
  }
  if (offList(model.resolutions, resolution)) facts.push(`no resolution ${resolution}`);
  if (offList(model.aspectRatios, aspectRatio)) facts.push(`no aspect ratio ${aspectRatio}`);
  return catalogueHint(model.modelId, facts);
}

// buildVideoWire builds the submit URL, headers and serialized body per wire
// shape (never by provider name — the wire shape is the single discriminator).
// videoSubmit POSTs the body; videoPreviewRequest returns it (ADR-106).
//
//   - VideoGrok (xAI), VideoZhipu (CogVideoX), VideoTogether, VideoMinimax and
//     VideoVidu share the simple {model, prompt} submit body. They differ only in which response
//     field carries the poll handle: Grok returns it as request_id, Zhipu and
//     Together as the top-level id.
//   - VideoQwen (DashScope) nests the prompt under an `input` object
//     ({model, input:{prompt}}) and requires the X-DashScope-Async: enable
//     header.
//   - VideoBedrock (Nova Reel) nests the prompt under modelInput and carries
//     the caller S3 URI under outputDataConfig, and is signed with SigV4 (the
//     auth header map does not apply).
//
// The body and any per-shape headers are selected by wire shape (never
// provider name); the poll handle id is always read from the config-declared
// dotted path (vgCfg.submitHandleField).
function buildVideoWire(
  prepared: PreparedVideo,
): { url: string; headers: Record<string, string>; body: string } {
  const { b, provider, cfg, vgCfg, variant, parts, lastFrame, referenceImages } = prepared;
  const model = b._model;
  const durationSeconds = b._duration;
  const aspectRatio = b._aspectRatio;
  const resolution = b._resolution;
  const audio = b._audio;
  const baseUrl = videoBaseUrl(provider, cfg, vgCfg);
  const headers = buildAuthHeaders(provider, cfg);
  // Submit endpoint is the selected request variant's (ADR-096), resolved
  // against the config-declared base (Option D); handle id read from the config-declared dotted path (OQ7).
  let body: Record<string, unknown>;
  let postHeaders = headers;
  if (vgCfg.wireShape === "VideoQwen") {
    body = { model, input: { prompt: joinPromptText(parts) } };
    // DashScope's async submit requires this header; set per-request only so
    // it never leaks into the shared auth-header map.
    postHeaders = { ...headers, "X-DashScope-Async": "enable" };
  } else if (vgCfg.wireShape === "VideoPixVerse") {
    // PixVerse requires all five fields; the generic surface is prompt-only, so
    // duration/quality/aspect_ratio are sent as reference-anchored defaults
    // (valid across the recorded models). The per-request Ai-trace-id header
    // (UUID, unique per request) is PixVerse's anti-cache key; set per-request
    // only so it never leaks into the shared auth-header map.
    body = {
      model,
      prompt: joinPromptText(parts),
      duration: 5,
      quality: "540p",
      aspect_ratio: "16:9",
    };
    postHeaders = { ...headers, "Ai-trace-id": newVideoTraceID() };
  } else if (vgCfg.wireShape === "VideoVertexVeo") {
    // Vertex Veo carries the model in the submit PATH (:predictLongRunning), not the body — so the body has no
    // model field. The prompt nests under instances[]; the optional parameters
    // object is omitted on the prompt-only hot path.
    const instance: Record<string, unknown> = { prompt: joinPromptText(parts) };
    // First frame (BUG-089): the seed rides at instances[0].image as raw
    // base64 + mimeType (no data: prefix), per the Vertex Veo reference (read
    // 2026-10-15).
    const veoSeed = videoSeedImage(parts);
    if (veoSeed) instance.image = veoImage(veoSeed);
    // Last frame and asset reference images (BUG-089): same
    // {bytesBase64Encoded, mimeType} wrapper. With reference images and no
    // duration, the body asks for 8 seconds, sent as the NUMBER 8.
    if (lastFrame) instance.lastFrame = veoImage(lastFrame);
    body = { instances: [instance] };
    const params: Record<string, unknown> = {};
    if (referenceImages.length > 0) {
      instance.referenceImages = referenceImages.map((img) => ({
        image: veoImage(img),
        referenceType: "asset",
      }));
      params.durationSeconds = 8;
    }
    // Video options (HANDOFF-100): parameters.durationSeconds (a JSON number),
    // aspectRatio and resolution, each only when set. A set duration replaces
    // the 8 that reference images ask for.
    if (durationSeconds > 0) params.durationSeconds = durationSeconds;
    if (aspectRatio) params.aspectRatio = aspectRatio;
    if (resolution) params.resolution = resolution;
    if (audio !== undefined) params.generateAudio = audio;
    if (Object.keys(params).length > 0) body.parameters = params;
  } else if (vgCfg.wireShape === "VideoBedrock") {
    // Nova Reel carries the model in the BODY (modelId, unlike the Converse
    // chat path) and writes the mp4 to the caller's S3 bucket. The optional
    // videoGenerationConfig is omitted on the prompt-only hot path (provider
    // defaults apply).
    body = {
      modelId: model,
      modelInput: {
        taskType: "TEXT_VIDEO",
        textToVideoParams: { text: joinPromptText(parts) },
      },
      outputDataConfig: {
        s3OutputDataConfig: { s3Uri: b._outputURI },
      },
    };
  } else if (vgCfg.wireShape === "VideoGeminiOmni") {
    // Gemini Omni (HANDOFF-109): a string input and a video response_format.
    // background + store make the reply carry the interaction id that the
    // handle polls; validateGeminiOmniInputs has rejected every non-text input
    // and a duration.
    const format: Record<string, unknown> = { type: "video" };
    if (aspectRatio) format.aspect_ratio = aspectRatio;
    if (resolution) format.resolution = resolution;
    body = {
      model,
      input: joinPromptText(parts),
      response_format: format,
      background: true,
      store: true,
    };
  } else if (vgCfg.wireShape === "VideoOpenRouter") {
    body = { model, prompt: joinPromptText(parts) };
    // Image-to-video (HANDOFF-091): each frame is an OpenRouter
    // ContentPartImage plus frame_type, first_frame then last_frame (live
    // probe 2026-10-18; openrouter.ai/openapi.json).
    const seed = videoSeedImage(parts);
    if (seed) {
      const frames = [openRouterFrame(seed, "first_frame")];
      if (lastFrame) frames.push(openRouterFrame(lastFrame, "last_frame"));
      body.frame_images = frames;
    }
    // Reference images (owner, 2026-11-16): input_references, the same
    // ContentPartImage items the image path sends; bytes as data URLs, then
    // each HTTPS URL as is (live probes S and U, 2026-11-16).
    const refs = openRouterReferences(referenceImages, b._referenceImageUrls);
    if (refs.length > 0) body.input_references = refs;
    setRootVideoOptions(body, durationSeconds, aspectRatio, resolution);
    if (audio !== undefined) body.generate_audio = audio;
  } else if (
    vgCfg.wireShape === "VideoGrok" ||
    vgCfg.wireShape === "VideoZhipu" ||
    vgCfg.wireShape === "VideoTogether" ||
    vgCfg.wireShape === "VideoMinimax" ||
    vgCfg.wireShape === "VideoVidu"
  ) {
    body = { model, prompt: joinPromptText(parts) };
    // Image-to-video (BUG-010): when a seed frame is present (reachable in
    // this arm only for grok-imagine-video; Veo has its own arm above),
    // inline it as a data URL in xAI's image.url field — the same encoding the
    // Grok image-edit path uses. Absent on the text-to-video hot path, so the
    // existing video-grok golden is unchanged.
    const seed = videoSeedImageURL(parts);
    if (seed) body.image = { url: seed };
    // Only VideoGrok in this arm sends the options (HANDOFF-100); the other
    // shapes reject a set option in validateVideoOptions.
    if (vgCfg.wireShape === "VideoGrok") {
      setRootVideoOptions(body, durationSeconds, aspectRatio, resolution);
    }
  } else {
    const _exhaustive: never = vgCfg.wireShape;
    throw new APIError({ provider: cfg.name, statusCode: 0, message: `video submit: unsupported wire shape ${String(_exhaustive)}` });
  }
  // {model} in the submit endpoint is substituted with the per-call model
  // (Veo's :predictLongRunning path); a no-op for providers that carry the
  // model in the body.
  const submitUrl = baseUrl + variant.endpoint.replace("{model}", model);
  return { url: submitUrl, headers: postHeaders, body: writeJson(body) };
}

// readVideoHandle reads the provider-assigned poll handle id from the submit
// reply, at the config-declared dotted path (vgCfg.submitHandleField).
function readVideoHandle(provider: string, respText: string, vgCfg: VideoGenDef): string {
  const raw = JSON.parse(respText) as Record<string, unknown>;
  const id = lookupHandleField(raw, vgCfg.submitHandleField);
  if (!id) {
    throw new APIError({ provider, statusCode: 0, message: `video submit: empty handle field ${vgCfg.submitHandleField}` });
  }
  return id;
}

// videoBaseUrl resolves the base for the video API (Option D): an explicit
// per-client override wins (tests point it at a mock; users at a proxy), else
// the provider's distinct video base (vgCfg.videoBaseUrl) when the video host
// differs from chat, else the chat base. Endpoints are always relative paths
// joined to this base — never absolute — so the host stays overridable. Mirror
// of go/video.go videoBaseURL.
function videoBaseUrl(
  provider: Provider,
  cfg: ProviderSpec,
  vgCfg: VideoGenDef,
): string {
  const override = baseUrlOverride(provider);
  if (override) return override;
  let base = vgCfg.videoBaseUrl || cfg.baseUrl;
  // SigV4 hosts carry a {region} placeholder (Bedrock:
  // bedrock-runtime.{region}.amazonaws.com) resolved from the region env var;
  // a no-op for every provider without the placeholder.
  if (cfg.regionEnvVar) {
    base = base.replaceAll("{region}", process.env[cfg.regionEnvVar] || "");
  }
  return base;
}

//
// OQ7) and joins it to the resolved video base.
function videoPollURL(pollEndpoint: string, base: string, id: string): string {
  return base + pollEndpoint.replace("{id}", id);
}

// lookupHandleField descends a dotted path (e.g. "id", "output.task_id")
// through the decoded submit response, returning the leaf or "".
function lookupHandleField(
  raw: Record<string, unknown>,
  path: string,
): string {
  if (!path) return "";
  let cur: unknown = raw;
  for (const seg of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return "";
    cur = (cur as Record<string, unknown>)[seg];
  }
  // The leaf is usually a string handle, but some providers return a numeric
  // job id (PixVerse's Resp.video_id is an integer) — format it back to its
  // integer string form.
  if (typeof cur === "string") return cur;
  if (typeof cur === "number") return String(Math.trunc(cur));
  return "";
}

// newVideoTraceID returns an RFC-4122 v4 UUID string, used for providers that
// require a unique per-request trace header (PixVerse's Ai-trace-id, an
// anti-cache key). crypto.randomUUID is available in Bun and modern runtimes.
function newVideoTraceID(): string {
  return crypto.randomUUID();
}

// parseVideoPoll decodes one poll response per wire shape. Returns the
// finished VideoResponse when the job reached terminal-success, null while
// still pending, and throws when the job failed or expired.
//   - VideoGrok: {"status": "done", "video": {"url", "duration"}} or
//     {"status": "failed", "error": {"code", "message"}}.
//   - VideoZhipu: {"task_status": "SUCCESS"|"FAIL"|"PROCESSING",
//     "video_result": [{"url"}]}.
//   - VideoTogether: {"status": "completed"|"failed"|"cancelled"|"queued"|
//     "in_progress", "outputs": {"video_url"}}.
//   - VideoQwen: {"output": {"task_status": "SUCCEEDED"|"FAILED"|"CANCELED"|
//     "PENDING"|"RUNNING"|"UNKNOWN", "video_url"}}.
//   - VideoOpenRouter: {"status": "completed"|"failed"|"cancelled"|"expired"|
//     "pending"|"in_progress", "unsigned_urls": [url], "error": "..."}.
//   - VideoGeminiOmni: {"status": "completed"|"in_progress"|..., "steps": [...],
//     "error": {"message"}}.
// On a finished poll the usage is read at the config's video usage paths; an
// empty path leaves that dimension unreported.
function parseVideoPoll(
  vgCfg: VideoGenDef,
  cfg: ProviderSpec,
  raw: unknown,
): VideoResponse | null {
  const resp = parseVideoPollShape(cfg.name, vgCfg, raw);
  if (resp) {
    resp.usage = {
      input: optIntPath(raw, vgCfg.usageInputPath),
      output: optIntPath(raw, vgCfg.usageOutputPath),
      reasoning: optIntPath(raw, vgCfg.usageReasoningPath),
      cost: decodeCost(raw, vgCfg.usageCostPath, cfg),
    };
  }
  return resp;
}

// parseVideoPollShape is parseVideoPoll's per-wire-shape status and result
// transform over the decoded poll body.
function parseVideoPollShape(
  provider: string,
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse | null {
  // Exhaustive over the wire-shape union: a future shape without a poll arm
  // is a compile error here, not a silent Grok fallthrough that would hang
  // the poll loop on a never-terminal status.
  switch (vgCfg.wireShape) {
    case "VideoGeminiOmni": {
      // Interactions status (HANDOFF-109): in_progress is the only running
      // state; every status other than completed ends the job.
      const root = raw as { status?: unknown; error?: { message?: unknown } };
      const status = typeof root.status === "string" ? root.status : "";
      switch (status) {
        case "completed":
          return videoResultFromGeminiOmni(provider, vgCfg, raw);
        case "in_progress":
          return null;
        default: {
          const m = root.error?.message;
          const msg = typeof m === "string" && m ? m : status;
          throw new APIError({ provider, statusCode: 0, message: `video generation ${status}: ${msg}` });
        }
      }
    }
    case "VideoTogether": {
      const root = raw as { status?: unknown };
      const status = typeof root.status === "string" ? root.status : "";
      switch (status) {
        case "completed":
          return videoResultFromTogether(vgCfg, raw);
        case "failed":
        case "cancelled":
          throw new APIError({ provider, statusCode: 0, message: `video generation ${status}` });
        default:
          return null; // queued, in_progress (or any non-terminal status)
      }
    }
    case "VideoOpenRouter": {
      const root = raw as { status?: unknown; error?: unknown };
      const status = typeof root.status === "string" ? root.status : "";
      switch (status) {
        case "completed": {
          // A completed poll without unsigned_urls[0] must be an error, not an
          // empty success (mirrors the Vertex Veo done-without-bytes guard).
          const result = videoResultFromOpenRouter(vgCfg, raw);
          if (result.videos.length === 0 || !result.videos[0]!.url) {
            throw new APIError({ provider, statusCode: 0, message: "video generation: completed but carried no unsigned_urls" });
          }
          return result;
        }
        case "failed":
        case "cancelled":
        case "expired": {
          const msg =
            typeof root.error === "string" && root.error ? root.error : status;
          throw new APIError({ provider, statusCode: 0, message: `video generation ${status}: ${msg}` });
        }
        default:
          return null; // pending, in_progress (or any non-terminal status)
      }
    }
    case "VideoQwen": {
      const root = raw as { output?: { task_status?: unknown } };
      const output = root.output;
      const status =
        output && typeof output.task_status === "string"
          ? output.task_status
          : "";
      switch (status) {
        case "SUCCEEDED":
          return videoResultFromQwen(vgCfg, raw);
        case "FAILED":
        case "CANCELED":
          throw new APIError({ provider, statusCode: 0, message: `video generation ${status}` });
        default:
          return null; // PENDING, RUNNING, UNKNOWN (or any non-terminal status)
      }
    }
    case "VideoMinimax": {
      // Two-hop: terminal-success yields a file_id, not a URL. Return an empty
      // response to signal done; wait() performs the file-retrieve hop (gated
      // on vgCfg.fileEndpoint) and fills the URL.
      const root = raw as { status?: unknown };
      const status = typeof root.status === "string" ? root.status : "";
      switch (status) {
        case "Success":
          return buildVideoResponse([]);
        case "Fail":
          throw new APIError({ provider, statusCode: 0, message: "video generation failed" });
        default:
          return null; // Queueing, Preparing, Processing
      }
    }
    case "VideoZhipu": {
      const root = raw as { task_status?: unknown };
      const status =
        typeof root.task_status === "string" ? root.task_status : "";
      switch (status) {
        case "SUCCESS":
          return videoResultFromZhipu(vgCfg, raw);
        case "FAIL":
          throw new APIError({ provider, statusCode: 0, message: "video generation failed" });
        default:
          return null; // PROCESSING (or any non-terminal status)
      }
    }
    case "VideoVidu": {
      // Vidu (Shengshu) task poll: state success terminal-success, failed
      // terminal-error, created/queueing/processing pending. The finished
      // video URL sits at creations[0].url (url delivery, single-hop).
      const root = raw as {
        state?: unknown;
        err_code?: unknown;
        message?: unknown;
      };
      const state = typeof root.state === "string" ? root.state : "";
      switch (state) {
        case "success":
          return videoResultFromVidu(vgCfg, raw);
        case "failed": {
          let msg = "operation failed";
          if (typeof root.err_code === "string" && root.err_code) {
            msg = root.err_code;
          } else if (typeof root.message === "string" && root.message) {
            msg = root.message;
          }
          throw new APIError({ provider, statusCode: 0, message: `video generation failed: ${msg}` });
        }
        default:
          return null; // created, queueing, processing (or any non-terminal state)
      }
    }
    case "VideoPixVerse": {
      // PixVerse status poll: the status is an INTEGER code nested under Resp.
      // 1=success (terminal), 7/8=failed (terminal-error), 5=generating
      // (pending). The finished video URL sits at Resp.url (url delivery).
      const root = raw as { Resp?: { status?: unknown } };
      const status =
        root.Resp && typeof root.Resp.status === "number"
          ? root.Resp.status
          : -1;
      switch (status) {
        case 1:
          return videoResultFromPixVerse(vgCfg, raw);
        case 7:
        case 8:
          throw new APIError({ provider, statusCode: 0, message: `video generation failed (status ${status})` });
        default:
          return null; // 5 (generating) or any non-terminal status
      }
    }
    case "VideoVertexVeo": {
      // Vertex Veo operation poll (fetchPredictOperation), an LRO: poll until
      // done=true; a done op carrying an error object is a terminal failure.
      // The finished video arrives as inline base64 in the poll body
      // (response.videos[0].bytesBase64Encoded), not a fetch URI.
      const root = raw as {
        done?: unknown;
        error?: { message?: unknown };
      };
      if (root.done !== true) {
        return null;
      }
      if (root.error && typeof root.error === "object") {
        const msg =
          typeof root.error.message === "string" && root.error.message
            ? root.error.message
            : "operation failed";
        throw new APIError({ provider, statusCode: 0, message: `video generation failed: ${msg}` });
      }
      // A done op carrying no decodable bytes must surface as an error, not a silent zero-byte success.
      const result = videoResultFromVertexVeo(vgCfg, raw);
      if (result.videos.length === 0 || !result.videos[0]!.bytes?.length) {
        throw new APIError({ provider, statusCode: 0, message: "video generation: operation done but carried no video bytes" });
      }
      return result;
    }
    case "VideoBedrock": {
      // Bedrock async-invoke status (GetAsyncInvoke): Completed terminal-
      // success, Failed terminal-error (failureMessage), InProgress pending.
      // On success the provider wrote the mp4 to the caller's S3 bucket and
      // echoes the URI.
      const root = raw as { status?: unknown; failureMessage?: unknown };
      const status = typeof root.status === "string" ? root.status : "";
      switch (status) {
        case "Completed": {
          // A Completed invocation that echoes no output s3 uri must surface as
          // an error, not a silent empty success (mirrors the Vertex Veo
          // done-without-bytes guard): the caller would otherwise get a "successful" response
          // whose url is empty and never find the mp4.
          const result = videoResultFromBedrock(vgCfg, raw);
          if (result.videos.length === 0 || !result.videos[0]!.url) {
            throw new APIError({ provider, statusCode: 0, message: "video generation: completed but carried no output s3 uri" });
          }
          return result;
        }
        case "Failed": {
          const msg =
            typeof root.failureMessage === "string" && root.failureMessage
              ? root.failureMessage
              : "operation failed";
          throw new APIError({ provider, statusCode: 0, message: `video generation failed: ${msg}` });
        }
        default:
          return null; // InProgress (or any non-terminal status)
      }
    }
    case "VideoGrok": {
      const root = raw as { status?: unknown; error?: unknown };
      const status = typeof root.status === "string" ? root.status : "";
      switch (status) {
        case "done":
          return videoResultFromGrok(vgCfg, raw);
        case "failed":
        case "expired": {
          let msg: string = status;
          const errObj = root.error as { message?: unknown } | undefined;
          if (errObj && typeof errObj.message === "string" && errObj.message) {
            msg = errObj.message;
          }
          throw new APIError({ provider, statusCode: 0, message: `video generation ${status}: ${msg}` });
        }
        default:
          return null; // pending (or any non-terminal status)
      }
    }
    default: {
      const _exhaustive: never = vgCfg.wireShape;
      throw new APIError({ provider, statusCode: 0, message: `video poll: unsupported wire shape ${String(_exhaustive)}` });
    }
  }
}

// videoResultFromGrok extracts the finished video from a Grok poll response.
// Grok uses url delivery: VideoData.url carries a temporary xAI-hosted URL and
// bytes stays empty (the SDK does not download on the caller's behalf).
function videoResultFromGrok(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as {
    video?: { url?: unknown; duration?: unknown };
  };
  const video = root.video;
  if (!video || typeof video !== "object") {
    return buildVideoResponse([]);
  }
  const url = typeof video.url === "string" ? video.url : "";
  const data: VideoData = { mimeType: mime, url };
  if (typeof video.duration === "number") {
    data.durationSeconds = Math.trunc(video.duration);
  }
  return buildVideoResponse([data]);
}

// videoResultFromZhipu extracts the finished video from a Zhipu CogVideoX
// poll response. Zhipu uses url delivery: the finished video sits at
// video_result[0].url (no duration field on the result), so VideoData.url
// carries the temporary Zhipu-hosted URL and bytes stays empty.
function videoResultFromZhipu(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as { video_result?: unknown };
  const results = Array.isArray(root.video_result) ? root.video_result : [];
  if (results.length === 0) {
    return buildVideoResponse([]);
  }
  const first = results[0] as { url?: unknown };
  const url = typeof first.url === "string" ? first.url : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// videoResultFromVidu extracts the finished video from a Vidu (Shengshu) poll
// response. Vidu uses url delivery: the finished video sits at
// creations[0].url, so VideoData.url carries the temporary Vidu-hosted URL and
// bytes stays empty.
function videoResultFromVidu(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as { creations?: unknown };
  const creations = Array.isArray(root.creations) ? root.creations : [];
  if (creations.length === 0) {
    return buildVideoResponse([]);
  }
  const first = creations[0] as { url?: unknown };
  const url = typeof first.url === "string" ? first.url : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// videoResultFromPixVerse extracts the finished video from a PixVerse poll
// response. PixVerse uses url delivery: the finished video sits at Resp.url
// (nested under the Resp envelope), so VideoData.url carries the temporary
// PixVerse-hosted URL and bytes stays empty.
function videoResultFromPixVerse(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as { Resp?: { url?: unknown } };
  const resp = root.Resp;
  if (!resp || typeof resp !== "object") {
    return buildVideoResponse([]);
  }
  const url = typeof resp.url === "string" ? resp.url : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// videoResultFromOpenRouter extracts the finished video from an OpenRouter
// poll response. OpenRouter uses download delivery: unsigned_urls[0] is an
// absolute content URL that needs the API key, so it goes into VideoData.url
// for the download step. The signed urls[] array is a secret and is never read.
function videoResultFromOpenRouter(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const urls = (raw as { unsigned_urls?: unknown }).unsigned_urls;
  if (!Array.isArray(urls) || typeof urls[0] !== "string") {
    return buildVideoResponse([]);
  }
  return buildVideoResponse([{ mimeType: mime, url: urls[0] }]);
}

// videoResultFromTogether extracts the finished video from a Together poll
// response. Together uses url delivery: the finished video sits at
// outputs.video_url, so VideoData.url carries the temporary Together-hosted
// URL and bytes stays empty.
function videoResultFromTogether(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as { outputs?: { video_url?: unknown } };
  const outputs = root.outputs;
  if (!outputs || typeof outputs !== "object") {
    return buildVideoResponse([]);
  }
  const url = typeof outputs.video_url === "string" ? outputs.video_url : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// videoResultFromQwen extracts the finished video from a DashScope (Qwen) poll
// response. Qwen uses url delivery: the finished video sits at
// output.video_url, so VideoData.url carries the temporary DashScope-hosted URL
// and bytes stays empty.
function videoResultFromQwen(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as { output?: { video_url?: unknown } };
  const output = root.output;
  if (!output || typeof output !== "object") {
    return buildVideoResponse([]);
  }
  const url = typeof output.video_url === "string" ? output.video_url : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// resolveVideoFile performs the two-hop file-retrieve step for providers whose
// terminal poll yields a file reference rather than a finished video URL
// (vgCfg.fileEndpoint set, e.g. minimax): extract the file id from the terminal
// poll body, GET the file endpoint (joined to the resolved video base), and
// extract the finished reference. file-id and result locations are wire-shape-
// keyed (the transform); the endpoint is config.
async function resolveVideoFile(
  base: string,
  vgCfg: VideoGenDef,
  pollRaw: unknown,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  signal?: AbortSignal,
): Promise<VideoResponse> {
  const root = pollRaw as { file_id?: unknown };
  const fileId = videoFileId(root.file_id);
  if (!fileId) {
    throw new APIError({ provider: via.name, statusCode: 0, message: "video file hop: terminal poll carried no file_id" });
  }
  const fileUrl = base + vgCfg.fileEndpoint.replace("{file_id}", fileId);
  const fileText = await fetchText(fileUrl, headers, via, "file_retrieve", signal);
  const fileRaw = JSON.parse(fileText) as unknown;
  return videoResultFromMinimaxFile(vgCfg, fileRaw);
}

// videoFileId reads the minimax terminal poll's file_id, which the API may
// encode as a string or a (large) integer.
function videoFileId(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(Math.trunc(v));
  return "";
}

// videoResultFromMinimaxFile extracts the finished video from a minimax
// file-retrieve response. minimax uses url delivery: the download URL sits at
// file.download_url, so VideoData.url carries it and bytes stays empty.
function videoResultFromMinimaxFile(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as { file?: { download_url?: unknown } };
  const file = root.file;
  if (!file || typeof file !== "object") {
    return buildVideoResponse([]);
  }
  const url = typeof file.download_url === "string" ? file.download_url : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// videoResultFromVertexVeo extracts the finished video from a Vertex Veo
// fetchPredictOperation poll response. Vertex Veo returns the bytes inline as
// base64 at
// response.videos[0].bytesBase64Encoded with the mime at .mimeType. This is
// download delivery with NO fetch hop: the bytes are decoded straight into
// VideoData.bytes here and VideoData.url stays empty, so the wait() download
// step (downloadVideoBytes) finds no url and no-ops — the source-XOR contract
// holds (VID-004: download delivery returns bytes, never a url).
function videoResultFromVertexVeo(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  let mime = videoFallbackMime(vgCfg);
  const root = raw as { response?: { videos?: unknown } };
  const videos = Array.isArray(root.response?.videos)
    ? root.response.videos
    : [];
  if (videos.length === 0) {
    return buildVideoResponse([]);
  }
  const first = videos[0] as {
    mimeType?: unknown;
    bytesBase64Encoded?: unknown;
  };
  if (typeof first.mimeType === "string" && first.mimeType) {
    mime = first.mimeType;
  }
  const b64 =
    typeof first.bytesBase64Encoded === "string"
      ? first.bytesBase64Encoded
      : "";
  if (!b64) {
    return buildVideoResponse([]);
  }
  return buildVideoResponse([{ mimeType: mime, bytes: base64ToBytes(b64) }]);
}

// videoResultFromGeminiOmni extracts the finished video from a completed
// Gemini Omni interaction (HANDOFF-109). The video arrives inline as base64 in
// the model_output step's video item, found by type
// (lastInteractionOutputItem). Download delivery with no fetch hop, like
// Vertex Veo: bytes is filled and url stays empty. A completed reply with no
// video item is an error.
function videoResultFromGeminiOmni(
  provider: string,
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const item = lastInteractionOutputItem(raw as { steps?: unknown }, "video");
  const b64 = typeof item?.data === "string" ? item.data : "";
  if (!b64) {
    throw new APIError({ provider, statusCode: 0, message: "video generation: completed but carried no video item in steps[model_output].content" });
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b64);
  } catch (err) {
    throw new APIError({ provider, statusCode: 0, message: `decode gemini omni video bytes: ${err instanceof Error ? err.message : String(err)}` });
  }
  const mime =
    typeof item?.mime_type === "string" && item.mime_type
      ? item.mime_type
      : videoFallbackMime(vgCfg);
  return buildVideoResponse([{ mimeType: mime, bytes }]);
}

// videoResultFromBedrock extracts the finished video reference from a Bedrock
// Nova Reel poll response. Bedrock uses output-uri delivery: the provider wrote
// the mp4 to the caller's own S3 bucket and the finished poll echoes the S3 URI
// at outputDataConfig.s3OutputDataConfig.s3Uri. The SDK surfaces it as
// VideoData.url with bytes empty — the wait() delivery step never downloads it
// (only DeliveryDownload fetches), so the caller fetches from S3 with their own
// tooling (VID-005).
function videoResultFromBedrock(
  vgCfg: VideoGenDef,
  raw: unknown,
): VideoResponse {
  const mime = videoFallbackMime(vgCfg);
  const root = raw as {
    outputDataConfig?: { s3OutputDataConfig?: { s3Uri?: unknown } };
  };
  const s3 = root.outputDataConfig?.s3OutputDataConfig;
  const url = s3 && typeof s3.s3Uri === "string" ? s3.s3Uri : "";
  return buildVideoResponse([{ mimeType: mime, url }]);
}

// pathEscapeSegment encodes a value as a single URL path segment, mirroring
// Go's url.PathEscape: '/' becomes %2F (keeping it one segment) but ':' stays
// literal — which matches Bedrock's SigV4 canonicalization (the live-verified
// Converse chat path signs a model id carrying ':' literally and AWS accepts
// it). signSigV4 canonicalizes the URL's pathname, and new URL().pathname
// preserves both the literal ':' and the %2F, so the signed path equals the
// wire path.
function pathEscapeSegment(s: string): string {
  return encodeURIComponent(s).replace(/%3A/gi, ":");
}

/**
 * sameOriginHeaders returns `headers` when `targetUrl` has the same origin
 * (scheme, host and port) as `calledUrl`, the URL the SDK just requested, and
 * no headers otherwise (sameOrigin in http.ts). `headers` carries the API
 * key, and `targetUrl` comes from a provider reply, so a reply that names
 * another host must not receive the key (BUG-128). A `targetUrl` that is not
 * an absolute http or https URL gets no headers.
 * Exported for the unit test only; the tag keeps it out of the published
 * type declarations.
 * @internal
 */
export function sameOriginHeaders(
  calledUrl: string,
  targetUrl: string,
  headers: Record<string, string>,
): Record<string, string> {
  return sameOrigin(calledUrl, targetUrl) ? headers : {};
}

// downloadVideoBytes fetches the finished video for download-delivery providers
// (vgCfg.outputDelivery === DeliveryDownload, e.g. OpenRouter). The poll result placed
// the temporary fetch URI in VideoData.url; this GETs each one and moves the
// payload into VideoData.bytes, clearing url so the source-XOR contract holds
// (VID-004): download delivery returns bytes, never a url. The provider's auth
// headers go only to a URL on the origin of pollUrl, the request the SDK just
// made (sameOriginHeaders, BUG-128).
async function downloadVideoBytes(
  provider: Provider,
  cfg: ProviderSpec,
  pollUrl: string,
  resp: VideoResponse,
  signal?: AbortSignal,
): Promise<VideoResponse> {
  const headers = buildAuthHeaders(provider, cfg);
  for (const video of resp.videos) {
    if (!video.url) continue;
    video.bytes = await fetchBytes(
      video.url,
      sameOriginHeaders(pollUrl, video.url, headers),
      provider,
      "download",
      signal,
    );
    video.url = "";
  }
  return resp;
}

// videoFallbackMime returns the first model's output MIME, used when the
// provider does not echo a MIME on the result.
function videoFallbackMime(vgCfg: VideoGenDef): string {
  return vgCfg.models.length > 0 ? vgCfg.models[0]!.outputMime : "video/mp4";
}

function buildVideoResponse(videos: VideoData[]): VideoResponse {
  return {
    videos,
    usage: {},
  };
}

/**
 * normalizeVideoParts enforces the XOR rule on the chain-accumulated parts.
 * Both empty (neither Prompt nor Parts) is a validation error. The chain has
 * no distinct prompt/parts split at this layer; submit(msg) folds msg into a
 * trailing text part, so an empty result means the caller set nothing.
 */
function normalizeVideoParts(parts: Part[]): Part[] {
  if (parts.length === 0) {
    throw new ValidationError("prompt", "set either prompt or parts");
  }
  return parts;
}

function joinPromptText(parts: Part[]): string {
  return parts
    .filter((p): p is { text: string } => hasPart(p, "text"))
    .map((p) => p.text)
    .join("\n");
}

// videoSeedImage returns the single image-to-video seed frame, or undefined on
// the text-to-video hot path. Throws on more than one image part: every wired
// image-to-video shape (Grok, BUG-010; Vertex Veo first frame, BUG-089) conditions on
// a single seed frame, so rejecting is honest where silently using the first
// would reintroduce the silent-drop bug.
function videoSeedImage(parts: Part[]): MediaRef | undefined {
  const images = parts.filter(
    (p): p is { image: MediaRef } => hasPart(p, "image"),
  );
  if (images.length > 1) {
    throw new ValidationError(
      "parts",
      "image-to-video conditions on a single seed frame; pass one image part",
    );
  }
  return images[0]?.image;
}

// veoImage is a Veo image object: raw base64 bytes and the MIME type.
// openRouterFrame is one OpenRouter frame_images item.
function openRouterFrame(img: MediaRef, frameType: string): Record<string, unknown> {
  return { ...imageURLContentPart(img), frame_type: frameType };
}

// openRouterReferences is the OpenRouter input_references list: each byte
// reference as a data URL, then each URL reference, in call order.
function openRouterReferences(
  referenceImages: MediaRef[],
  referenceImageUrls: string[],
): Array<Record<string, unknown>> {
  return [
    ...referenceImages.map(imageURLContentPart),
    ...referenceImageUrls.map((url) => ({ type: "image_url", image_url: { url } })),
  ];
}

// videoReferenceCount is the request's reference images, bytes and URL.
function videoReferenceCount(b: Video): number {
  return b._referenceImages.length + b._referenceImageUrls.length;
}

function veoImage(img: MediaRef): Record<string, string> {
  return {
    bytesBase64Encoded: bytesToBase64(img.bytes),
    mimeType: img.mimeType,
  };
}

// validateVideoFrames rejects a last frame or reference images the model or
// the request cannot carry, before any HTTP call (BUG-089). Same rules, order
// and messages as go/video.go validateVideoFrames: a stated-false last frame,
// stated-false reference images, a URL reference on a config without
// acceptsReferenceImageUrl, more references (bytes and URL) than the model's
// maxReferenceImages, and a last frame without a first frame. The two
// stated-false rules block only on a config whose provider ignores the option
// (ADR-102 MPT-006 G6); an unlisted model (undefined) skips the per-model
// rules (ADR-102 MPT-001). Which inputs a provider takes together is decided
// by its request variants (selectRequestVariant), not here.
function validateVideoFrames(
  providerName: string,
  cfg: VideoGenDef,
  model: VideoModelDef | undefined,
  imageCount: number,
  b: Video,
): void {
  const lastFrame = b._lastFrame;
  const refs = videoReferenceCount(b);
  if (
    lastFrame &&
    model !== undefined &&
    statedFalseBlocks(cfg.ignoresUnsupported, "LastFrame", model.supportsLastFrame)
  ) {
    throw new ValidationError("last_frame", `${model.modelId} does not accept a last frame`);
  }
  if (
    refs > 0 &&
    model !== undefined &&
    statedFalseBlocks(cfg.ignoresUnsupported, "AddReferenceImage", model.supportsReferenceImages)
  ) {
    throw new ValidationError(
      "reference_images",
      `${model.modelId} does not accept reference images`,
    );
  }
  if (b._referenceImageUrls.length > 0 && !cfg.acceptsReferenceImageUrl) {
    throw new ValidationError(
      "reference_image_urls",
      `${providerName} video does not take reference images by URL`,
    );
  }
  const max = model?.maxReferenceImages ?? 0;
  if (model !== undefined && max > 0 && refs > max) {
    throw new ValidationError(
      "reference_images",
      `${model.modelId} takes at most ${max} reference images, got ${refs}`,
    );
  }
  if (lastFrame && imageCount === 0) {
    throw new ValidationError("last_frame", "requires a first frame");
  }
}

// setRootVideoOptions sets the body-root duration, aspect_ratio and
// resolution of the VideoOpenRouter and VideoGrok bodies (HANDOFF-097,
// HANDOFF-100), each only when set, so the prompt-only body stays
// {model, prompt}. duration is a JSON integer; validateVideoOptions has
// already checked each value against the model.
function setRootVideoOptions(
  body: Record<string, unknown>,
  durationSeconds: number | bigint,
  aspectRatio: string,
  resolution: string,
): void {
  if (durationSeconds > 0) body.duration = durationSeconds;
  if (aspectRatio) body.aspect_ratio = aspectRatio;
  if (resolution) body.resolution = resolution;
}

// sameInteger reports whether a duration the caller set, a number or a
// bigint (owner, 2026-11-01, HANDOFF-111), is the integer n. === is false
// for 0n and 0, and Number() would round a bigint past 2^53. Exported for
// its unit test; the package barrel does not re-export it.
export function sameInteger(v: number | bigint, n: number): boolean {
  return typeof v === "bigint" ? v === BigInt(n) : v === n;
}

// videoShapeSendsOptions reports whether a video wire shape has body fields
// for duration, aspect ratio and resolution (HANDOFF-097, HANDOFF-100).
function videoShapeSendsOptions(shape: VideoGenDef["wireShape"]): boolean {
  return (
    shape === "VideoOpenRouter" ||
    shape === "VideoGrok" ||
    shape === "VideoVertexVeo" ||
    shape === "VideoGeminiOmni"
  );
}

// videoShapeSendsAudio reports whether a video wire shape has a body field for
// the audio switch: generate_audio on OpenRouter, parameters.generateAudio on
// Vertex Veo (both read 2026-11-10).
function videoShapeSendsAudio(shape: VideoGenDef["wireShape"]): boolean {
  return shape === "VideoOpenRouter" || shape === "VideoVertexVeo";
}

// validateGeminiOmniInputs rejects what Gemini Omni slice 1 cannot send,
// before any HTTP call (owner, 2026-10-29, ADR-097): a duration (Omni has no
// duration field), a seed frame, a last frame and reference images (llmkit
// sends text only). It is a config check on the wire shape, so it holds for
// every model on it (ADR-102 MPT-006). Same rules, order and messages as
// go/video.go validateGeminiOmniInputs.
function validateGeminiOmniInputs(
  vgCfg: VideoGenDef,
  parts: Part[],
  lastFrame: MediaRef | undefined,
  referenceImageCount: number,
  durationSeconds: number | bigint,
): void {
  if (vgCfg.wireShape !== "VideoGeminiOmni") return;
  if (!sameInteger(durationSeconds, 0)) {
    throw new ValidationError("duration", "llmkit sends no duration for Gemini Omni video");
  }
  if (parts.some((p) => hasPart(p, "image"))) {
    throw new ValidationError("parts", "Gemini Omni video sends text only, not a seed frame");
  }
  if (lastFrame) {
    throw new ValidationError("last_frame", "Gemini Omni video sends text only, not a last frame");
  }
  if (referenceImageCount > 0) {
    throw new ValidationError(
      "reference_images",
      "Gemini Omni video sends text only, not reference images",
    );
  }
}

// validateVideoOptions rejects a duration, aspect ratio, resolution or audio
// switch the provider or the model cannot take, before any HTTP call
// (HANDOFF-097). Same rules, order and messages as go/video.go
// validateVideoOptions:
//
//  1. A set option on a wire shape with no body field for it (see
//     videoShapeSendsOptions and videoShapeSendsAudio). The first set option
//     is named, in the order duration, aspect_ratio, resolution,
//     generate_audio.
//  2. A negative duration.
//
// A model's maximum duration, resolutions and aspect ratios are hints, not
// blocks (ADR-102 MPT-006 G5): the provider answers an off-list value.
function validateVideoOptions(
  providerName: string,
  vgCfg: VideoGenDef,
  durationSeconds: number | bigint,
  aspectRatio: string,
  resolution: string,
  audio: boolean | undefined,
): void {
  const sendsOptions = videoShapeSendsOptions(vgCfg.wireShape);
  const opts: [string, boolean][] = [
    ["duration", !sendsOptions && !sameInteger(durationSeconds, 0)],
    ["aspect_ratio", !sendsOptions && aspectRatio !== ""],
    ["resolution", !sendsOptions && resolution !== ""],
    ["generate_audio", !videoShapeSendsAudio(vgCfg.wireShape) && audio !== undefined],
  ];
  for (const [field, set] of opts) {
    if (set) {
      throw new ValidationError(field, `${providerName} video does not send ${field}`);
    }
  }
  if (!sendsOptions) return;
  if (durationSeconds < 0) {
    throw new ValidationError("duration", "must be positive");
  }
}

// videoCarries is every input the request carries (ADR-096, ADR-108
// VIN-004), in the order reference images, seed frame, last frame; text only
// when it carries none. Variant selection rejects a combination the config has
// no request for, so Vertex refuses reference images with a frame. Mirrors
// go/video.go.
function videoCarries(
  imageCount: number,
  lastFrame: MediaRef | undefined,
  referenceImageCount: number,
): CarriedInput[] {
  const carries: CarriedInput[] = [];
  if (referenceImageCount > 0) carries.push("WithReferenceImages");
  if (imageCount > 0) carries.push("WithSeedFrame");
  if (lastFrame) carries.push("WithLastFrame");
  return carries.length > 0 ? carries : ["TextOnly"];
}

// videoSeedImageURL builds the Grok image-to-video seed-frame data URL
// (BUG-010): the image Part's bytes inlined as a data URL carried in xAI's
// image.url field, mirroring the Grok image-edit encoding in image.ts. Returns
// "" when no image part is present (the text-to-video hot path).
function videoSeedImageURL(parts: Part[]): string {
  const img = videoSeedImage(parts);
  if (!img) return "";
  return `data:${img.mimeType};base64,${bytesToBase64(img.bytes)}`;
}

// bytesToBase64 encodes bytes as standard base64, mirroring image.ts (the
// seed-image data URL must match the Grok image-edit encoding).
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)),
    );
  }
  return btoa(binary);
}

async function postJson(
  url: string,
  jsonBody: string,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  step: CallStep,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await sendHTTP(
    url,
    {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: jsonBody,
      signal,
    },
    via.timeoutMs,
    via.fetch,
  );
  const text = await resp.text();
  if (!resp.ok) {
    throw apiErrorFromReply(PROVIDERS[via.name], resp.status, resp.headers, text, step);
  }
  return text;
}

// postJsonText POSTs a pre-serialised JSON body string (the Vertex Veo poll
// carries {operationName} as the request body). Mirrors postJson but takes the
// already-stringified body so the poll body is built once before the loop.
async function postJsonText(
  url: string,
  jsonBody: string,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  step: CallStep,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await sendHTTP(
    url,
    {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: jsonBody,
      signal,
    },
    via.timeoutMs,
    via.fetch,
  );
  const text = await resp.text();
  if (!resp.ok) {
    throw apiErrorFromReply(PROVIDERS[via.name], resp.status, resp.headers, text, step);
  }
  return text;
}

async function fetchText(
  url: string,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  step: CallStep,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await sendHTTP(url, { headers, signal }, via.timeoutMs, via.fetch);
  const text = await resp.text();
  if (!resp.ok) {
    throw apiErrorFromReply(PROVIDERS[via.name], resp.status, resp.headers, text, step);
  }
  return text;
}

// deleteText sends a bodiless DELETE (the Gemini Omni stored-job delete,
// HANDOFF-109). A 4xx/5xx is an APIError, like fetchText. It goes through
// sendHTTP, so a transport failure does not expose the request URL (VULN-001).
async function deleteText(
  url: string,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  step: CallStep,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await sendHTTP(url, { method: "DELETE", headers, signal }, via.timeoutMs, via.fetch);
  const text = await resp.text();
  if (!resp.ok) {
    throw apiErrorFromReply(PROVIDERS[via.name], resp.status, resp.headers, text, step);
  }
  return text;
}

// fetchBytes is the video download GET. It is the one request that follows
// a redirect to another origin with the default client; the other origin
// gets no headers (sendHTTP dropHeadersOffOrigin).
async function fetchBytes(
  url: string,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  step: CallStep,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const resp = await sendHTTP(url, { headers, signal }, via.timeoutMs, via.fetch, true);
  if (!resp.ok) {
    const text = await resp.text();
    throw apiErrorFromReply(PROVIDERS[via.name], resp.status, resp.headers, text, step);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

// sigV4PostJson signs and sends a JSON POST with AWS SigV4, mirroring the chat
// path in request.ts executeRequest. Region/secret/session come from the AWS
// env vars; the signed canonical path equals the wire path (the body is
// content-hashed into the signature).
async function sigV4PostJson(
  url: string,
  jsonBody: string,
  provider: Provider,
  cfg: ProviderSpec,
  step: CallStep,
  signal?: AbortSignal,
): Promise<string> {
  const { signSigV4 } = await import("../sigv4.ts");
  const region = process.env[cfg.regionEnvVar] || "";
  const secret = process.env[cfg.secretKeyEnvVar] || "";
  const session = process.env[cfg.sessionTokenEnvVar] || "";
  // Content-Type is signed (CR-002 pack contract): the signer folds it into
  // the signed set and returns it, so the sent header equals the signed one.
  const headers = await signSigV4(
    url,
    new TextEncoder().encode(jsonBody),
    provider.apiKey,
    secret,
    session,
    region,
    cfg.serviceName,
    "POST",
    "application/json",
  );
  const resp = await sendHTTP(
    url,
    { method: "POST", headers, body: jsonBody, signal },
    provider.timeoutMs,
    provider.fetch,
  );
  const text = await resp.text();
  if (!resp.ok) {
    throw apiErrorFromReply(cfg, resp.status, resp.headers, text, step);
  }
  return text;
}

// sigV4Get signs and sends an empty-body GET with AWS SigV4 (the Bedrock poll).
async function sigV4Get(
  url: string,
  provider: Provider,
  cfg: ProviderSpec,
  step: CallStep,
  signal?: AbortSignal,
): Promise<string> {
  const { signSigV4 } = await import("../sigv4.ts");
  const region = process.env[cfg.regionEnvVar] || "";
  const secret = process.env[cfg.secretKeyEnvVar] || "";
  const session = process.env[cfg.sessionTokenEnvVar] || "";
  const headers = await signSigV4(
    url,
    new Uint8Array(),
    provider.apiKey,
    secret,
    session,
    region,
    cfg.serviceName,
    "GET",
  );
  const resp = await sendHTTP(url, { method: "GET", headers, signal }, provider.timeoutMs, provider.fetch);
  const text = await resp.text();
  if (!resp.ok) {
    throw apiErrorFromReply(cfg, resp.status, resp.headers, text, step);
  }
  return text;
}

// base64ToBytes decodes a base64 string to bytes, mirroring the image/music
// inline-media decode path (Vertex Veo returns the video inline as base64).
function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
