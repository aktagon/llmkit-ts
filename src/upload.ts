import { PROVIDERS } from "./providers/providers.ts";
import { fileUploadConfig } from "./providers/upload.ts";
import { APIError, ValidationError } from "./errors.ts";
import { extractPath } from "./paths.ts";
import { buildAuthHeaders, resolveModel } from "./request.ts";
import { firePost, firePre } from "./middleware.ts";
import type { Event, MiddlewareFn } from "./providers/middleware.ts";
import type { File as LLMFile, Provider } from "./types.ts";
import { sendHTTP, baseUrlOverride } from "./http.ts";
import { apiErrorFromReply } from "./error_reply.ts";
import { encodeMultipart, type MultipartField } from "./multipart.ts";

export interface UploadOptions {
  middleware?: MiddlewareFn[];
  // mimeType is the file part's Content-Type; unset sends application/octet-stream.
  mimeType?: string;
  signal?: AbortSignal;
}

export async function uploadFile(
  provider: Provider,
  data: Uint8Array,
  name: string,
  options: UploadOptions = {},
): Promise<LLMFile> {
  const cfg = PROVIDERS[provider.name];
  if (!cfg) {
    throw new ValidationError("provider", `unknown: ${provider.name}`);
  }
  if (!provider.apiKey) {
    throw new ValidationError("apiKey", "required");
  }
  const fu = fileUploadConfig(provider.name);
  if (!fu) {
    throw new ValidationError(
      "provider",
      `file upload not supported: ${provider.name}`,
    );
  }

  const baseEvent: Event = {
    op: "upload",
    phase: "pre",
    provider: provider.name,
    model: resolveModel(provider, cfg),
  };
  const veto = firePre(options.middleware, baseEvent);
  if (veto) throw veto;
  const start = performance.now();

  try {
    const baseUrl = baseUrlOverride(provider) || cfg.baseUrl;
    const uploadUrl = baseUrl + fu.endpoint;

    const headers = buildAuthHeaders(provider, cfg);
    if (fu.betaHeader) {
      headers["anthropic-beta"] = fu.betaHeader;
    }

    const fields: MultipartField[] = [
      {
        name: fu.fieldName,
        filename: name,
        contentType: options.mimeType || "application/octet-stream",
        bytes: data,
      },
    ];

    if (fu.extraFieldsJson) {
      try {
        const extras = JSON.parse(fu.extraFieldsJson) as Record<
          string,
          unknown
        >;
        for (const [k, v] of Object.entries(extras)) {
          fields.push({ name: k, value: String(v) });
        }
      } catch {
        //
      }
    }

    const form = encodeMultipart(fields);
    headers["Content-Type"] = form.contentType;
    const httpResp = await sendHTTP(uploadUrl, {
      method: "POST",
      headers,
      body: form.body,
      signal: options.signal,
    }, provider.timeoutMs, provider.fetch);
    const respText = await httpResp.text();
    if (!httpResp.ok) {
      throw apiErrorFromReply(cfg, httpResp.status, httpResp.headers, respText, "upload");
    }

    let raw: unknown;
    try {
      raw = JSON.parse(respText);
    } catch {
      throw new APIError({ provider: cfg.name, statusCode: httpResp.status, message: "upload: invalid JSON response" });
    }

    const result: LLMFile = {
      id: fu.responseIdPath ? extractPath(raw, fu.responseIdPath) : "",
      uri: fu.responseUriPath ? extractPath(raw, fu.responseUriPath) : "",
      name: fu.responseNamePath ? extractPath(raw, fu.responseNamePath) : name,
      mimeType: fu.responseMimePath
        ? extractPath(raw, fu.responseMimePath)
        : "",
    };
    firePost(options.middleware, {
      ...baseEvent,
      duration: performance.now() - start,
    });
    return result;
  } catch (err) {
    firePost(options.middleware, {
      ...baseEvent,
      err: err instanceof Error ? err : new Error(String(err)),
      duration: performance.now() - start,
    });
    throw err;
  }
}
