import { writeJson } from "./json_text.ts";
import { PROVIDERS, type CallStep, type ProviderSpec } from "./providers/providers.ts";
import {
  BATCH_REQUEST_ID_PREFIX,
  BATCH_SLOT_ERROR,
  BATCH_SLOT_MISSING,
  type BatchDef,
  type BatchLifecycle,
  batchConfig,
} from "./providers/batch.ts";
import { APIError, ValidationError } from "./errors.ts";
import { extractPath, extractRaw } from "./paths.ts";
import { extractRawJsonPath } from "./provider_turn.ts";
import { applyCaching } from "./caching.ts";
import { attachRaw, decodeResponseRaw } from "./response.ts";
import {
  appendBeta,
  buildAuthHeaders,
  encodeChat,
  resolveModel,
  type ChatRequest,
  type SendOptions,
} from "./request.ts";
import { firePost, firePre } from "./middleware.ts";
import type { Event } from "./providers/middleware.ts";
import { sendHTTP, baseUrlOverride } from "./http.ts";
import { apiErrorFromReply } from "./error_reply.ts";
import {
  classifyByConfig,
  nonEmptyValues,
  PollBody,
  pollJob,
  pollOnce,
  type Classification,
  type JobAdapter,
  type JobStatus,
  type LifecycleConfig,
} from "./job.ts";
import type {
  BatchHandle,
  Provider,
  Request as PromptRequest,
  Response as PromptResponse,
} from "./types.ts";
import { chatModelListed } from "./model_lookup.ts";

// BatchOptions are the poll policy of BatchHandle.wait and poll, plus the
// response handling (raw). The request-shaping options of every queued request
// travel on its Request (ADR-098 RQC-001), and submit takes SendOptions.
export interface BatchOptions {
  /**
   * Opt-in: populate each Response.raw with the parsed result line (ADR-014).
   */
  raw?: boolean;
  pollIntervalMs?: number;
  /**
   * pollTimeoutMs is the OVERALL poll-loop wall-clock backstop for waitBatch
   * (ADR-062 OQ-1) — NOT a per-request HTTP timeout (S05). Defaults to ~10 min;
   * overridable up to the provider's 24h window. When it fires, waitBatch throws
   * PollTimeoutError. poll() never times out (one round-trip), so it ignores this.
   */
  pollTimeoutMs?: number;
  /**
   * signal aborts a blocking waitBatch / poll early (S06). Maps 1:1 to Go's
   * context.Context — the poll loop rejects with the abort reason when signalled.
   */
  signal?: AbortSignal;
}

const DEFAULT_POLL_INTERVAL_MS = 2000;
// ~10-min overall poll-loop backstop (ADR-062 OQ-1). The blocking waitBatch loop
// was previously UNBOUNDED; this brings it down to a bounded short default,
// matching the other three SDKs. Mirror of go/batch.go batchPollTimeout.
const DEFAULT_POLL_TIMEOUT_MS = 10 * 60 * 1000;

export async function submitBatch(
  provider: Provider,
  requests: PromptRequest[],
  options: SendOptions = {},
): Promise<BatchHandle> {
  const cfg = PROVIDERS[provider.name];
  if (!cfg) {
    throw new ValidationError("provider", `unknown: ${provider.name}`);
  }
  if (!provider.apiKey) {
    throw new ValidationError("apiKey", "required");
  }
  const bc = batchConfig(provider.name);
  if (!bc || !bc.lifecycle) {
    throw new ValidationError(
      "provider",
      `batching not supported: ${provider.name}`,
    );
  }
  // The one validation step on every item (RQC-017), before the
  // batch_submit event: a bad item fails here (HANDOFF-105 F11).
  const items = requests.map((r, i) => {
    try {
      return encodeChat(provider, cfg, r);
    } catch (err) {
      // One request that cannot be sent stops the whole batch. An error
      // about a request's messages names the request; an option error holds
      // for every request and keeps its field (owner, 2026-11-26).
      if (err instanceof ValidationError && err.field.startsWith("messages[")) {
        // message is "<field>: <text>"; the new error keeps the text.
        const text = err.message.slice(err.field.length + 2);
        throw new ValidationError(`requests[${i}].${err.field}`, text);
      }
      throw err;
    }
  });

  // Every item comes from one builder, so the first item's model is the
  // batch's. An empty batch reports the provider's model.
  const model = items[0]?.request.model ?? resolveModel(provider, cfg);
  const baseEvent: Event = {
    op: "batch_submit",
    phase: "pre",
    provider: provider.name,
    model,
    modelUnlisted: !chatModelListed(provider.name, model),
  };
  const veto = firePre(options.middleware, baseEvent);
  if (veto) throw veto;
  const start = performance.now();

  try {
    const base = baseUrlOverride(provider) || cfg.baseUrl;
    const headers = buildAuthHeaders(provider, cfg);

    let body: Uint8Array;
    if (bc.inputMode === "FileReferenceInput") {
      const jsonl = await buildBatchJsonl(items, provider, cfg, bc, options);
      const fileId = await uploadBatchFile(base, jsonl, bc, headers, provider, options.signal);
      const payload: Record<string, unknown> = {
        [bc.inputField]: fileId,
        endpoint: bc.endpointPath,
        completion_window: bc.completionWindow,
      };
      body = new TextEncoder().encode(writeJson(payload));
    } else {
      const { payload, betaHeaders } = await buildBatchBody(
        items,
        provider,
        cfg,
        bc,
        options,
      );
      // The per-request bodies may require a contract-bearing anthropic-beta
      // (files-api / structured output) that buildAuthHeaders does not set — ride
      // it onto the batch CREATE request, else a file-referencing batch item
      // silently drops the beta (batch-modality witness family).
      for (const [k, v] of Object.entries(betaHeaders)) {
        headers[k] = k === "anthropic-beta" ? appendBeta(headers[k] ?? "", v) : v;
      }
      body = new TextEncoder().encode(writeJson(payload));
    }

    const createUrl = base + bc.lifecycle.createEndpoint;
    const httpResp = await sendHTTP(
      createUrl,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
        signal: options.signal,
      },
      provider.timeoutMs,
      provider.fetch,
    );
    const respText = await httpResp.text();
    if (!httpResp.ok) {
      throw apiErrorFromReply(cfg, httpResp.status, httpResp.headers, respText, "submit");
    }
    const raw: unknown = JSON.parse(respText);
    const id = extractPath(raw, bc.lifecycle.responseIdPath);
    if (!id) {
      throw new APIError({ provider: cfg.name, statusCode: 0, message: "batch create: empty batch ID" });
    }
    firePost(options.middleware, {
      ...baseEvent,
      duration: performance.now() - start,
    });
    return { id, provider, raw: !!options.raw };
  } catch (err) {
    firePost(options.middleware, {
      ...baseEvent,
      err: err instanceof Error ? err : new Error(String(err)),
      duration: performance.now() - start,
    });
    throw err;
  }
}

// waitBatch polls the batch lifecycle until a terminal state and returns the
// ordered responses. It is now a thin delegation to the shared job engine
// (ADR-062) — pollJob owns the loop, deadline, and state machine; BatchJobAdapter
// carries the batch-specific seams. Signature byte-unchanged. On a provider-
// reported failure it throws "batch failed: <status>"; on the deadline backstop it
// throws PollTimeoutError (POLL-008).
export async function waitBatch(
  handle: BatchHandle,
  options: BatchOptions = {},
): Promise<PromptResponse[]> {
  const adapter = newBatchAdapter(handle, options);
  return pollJob<PromptResponse[]>(handle.provider.name, adapter, options.signal);
}

// pollBatch performs exactly ONE provider round-trip and returns the normalized
// JobStatus (ADR-063 POLL-001) — the enterprise seam for callers driving the poll
// loop from their own orchestrator. On a completed batch JobStatus.result carries
// the ordered responses (the two-hop result fetch is performed inline); a provider-
// reported terminal failure yields state "failed" with the status on JobStatus.cause.
export async function pollBatch(
  handle: BatchHandle,
  options: BatchOptions = {},
): Promise<JobStatus<PromptResponse[]>> {
  const adapter = newBatchAdapter(handle, options);
  return pollOnce<PromptResponse[]>(adapter, options.signal);
}

// BatchJobAdapter binds the batch capability to the job engine's seams. It closes
// over the resolved base/headers + provider config so result can perform batch's
// two-hop (output_file_id -> GET /content). Mirror of go/batch.go batchAdapter.
class BatchJobAdapter implements JobAdapter<PromptResponse[]> {
  constructor(
    private readonly lc: LifecycleConfig,
    private readonly handle: BatchHandle,
    private readonly base: string,
    private readonly bc: BatchDef,
    private readonly headers: Record<string, string>,
    private readonly pollUrl: string,
    private readonly raw: boolean,
  ) {}

  config(): LifecycleConfig {
    return this.lc;
  }

  async poll(signal?: AbortSignal): Promise<PollBody> {
    const text = await fetchText(this.pollUrl, this.headers, this.handle.provider, "poll", signal);
    return new PollBody(JSON.parse(text) as Record<string, unknown>);
  }

  classify(body: PollBody): Classification {
    return classifyByConfig(this.lc, body);
  }

  async result(body: PollBody, signal?: AbortSignal): Promise<PromptResponse[]> {
    // The poll body is already decoded — hand it to fetchBatchResults so the
    // two-hop provider (OpenAI: output_file_id lives in this same status body)
    // skips a redundant status GET.
    return fetchBatchResults(
      this.handle,
      this.base,
      this.bc,
      this.headers,
      body.raw,
      this.raw,
      signal,
    );
  }
}

// newBatchAdapter assembles the batch adapter + its LifecycleConfig from the batch
// facts. errorValues comes from the generated pollingErrorValues fact (OpenAI:
// failed/expired/cancelled); when absent (Anthropic — batch "ended" is done,
// failures are per-request) it is empty and a stuck batch terminates at the
// deadline backstop rather than mislabelling a failed terminal. Mirror of
// go/batch.go newBatchAdapter.
function newBatchAdapter(
  handle: BatchHandle,
  options: BatchOptions,
): BatchJobAdapter {
  const cfg = PROVIDERS[handle.provider.name];
  if (!cfg) {
    throw new ValidationError("provider", `unknown: ${handle.provider.name}`);
  }
  const bc = batchConfig(handle.provider.name);
  if (!bc || !bc.lifecycle) {
    throw new APIError({ provider: cfg.name, statusCode: 0, message: `batch polling not available for ${handle.provider.name}` });
  }

  const base = baseUrlOverride(handle.provider) || cfg.baseUrl;
  const headers = buildAuthHeaders(handle.provider, cfg);
  const lifecycle = bc.lifecycle;
  const pollUrl = lifecycle.pollingEndpoint
    ? base + lifecycle.pollingEndpoint.replace("{id}", handle.id)
    : base + lifecycle.createEndpoint + "/" + handle.id;

  const lc: LifecycleConfig = {
    noun: "batch",
    statusPath: lifecycle.pollingStatusPath,
    doneValues: nonEmptyValues(lifecycle.pollingDoneValue),
    errorValues: lifecycle.pollingErrorValues,
    failureCodes: lifecycle.pollingFailureCodes,
    errorMessagePath: "",
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    pollTimeoutMs: options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
  };
  // ADR-014 cross-process resume: when a handle was persisted with .raw=true,
  // honor it even if options.raw is unset.
  const raw = !!options.raw || !!handle.raw;
  return new BatchJobAdapter(lc, handle, base, bc, headers, pollUrl, raw);
}

// fetchBatchResults fetches and parses completed batch results.
//
// A provider declares up to three result sources (HANDOFF-078): a direct result
// endpoint (Anthropic), and file IDs in the status body for the output file and
// the error file (OpenAI). Every source that is present is read, in that order;
// the call fails only when none is. The status body also carries the request
// count (bc.requestCountPaths), which fixes the number of result slots.
//
// finalStatus is the already-decoded poll body when the caller has it (the poll
// engine does). When absent and a file ID or the count is needed, the status is
// fetched. Mirror of go/batch.go fetchBatchResults.
async function fetchBatchResults(
  handle: BatchHandle,
  base: string,
  bc: BatchDef,
  headers: Record<string, string>,
  finalStatus: unknown,
  raw: boolean,
  signal?: AbortSignal,
): Promise<PromptResponse[]> {
  const lc = bc.lifecycle as BatchLifecycle;
  const needsStatus =
    !!lc.resultFileIdPath || !!lc.errorFileIdPath || bc.requestCountPaths.length > 0;
  let status = finalStatus;
  if ((status === undefined || status === null) && needsStatus) {
    const pollUrl = base + lc.createEndpoint + "/" + handle.id;
    status = JSON.parse(await fetchText(pollUrl, headers, handle.provider, "poll", signal)) as unknown;
  }

  const sources: string[] = [];
  if (lc.resultEndpoint) {
    const url = base + lc.resultEndpoint.replace("{id}", handle.id);
    sources.push(await fetchText(url, headers, handle.provider, "download", signal));
  }
  for (const idPath of [lc.resultFileIdPath, lc.errorFileIdPath]) {
    if (!idPath) continue;
    const fileId = extractPath(status, idPath);
    if (!fileId) continue;
    const fileUrl = base + lc.fileContentEndpoint.replace("{id}", fileId);
    sources.push(await fetchText(fileUrl, headers, handle.provider, "download", signal));
  }
  if (sources.length === 0) {
    throw new APIError({ provider: handle.provider.name, statusCode: 0, message: `batch results: no result source for ${handle.provider.name} batch ${handle.id}` });
  }
  const count = batchRequestCount(status, bc.requestCountPaths);
  return parseBatchResults(handle.provider.name, sources, bc, raw, count);
}

// batchRequestCount sums the numbers at paths in the status body. It returns
// undefined when no path resolves to a number.
function batchRequestCount(
  status: unknown,
  paths: readonly string[],
): number | undefined {
  let total: number | undefined;
  for (const path of paths) {
    // JSON numbers only, as in every other SDK: a numeric string is not a count.
    const n = extractRaw(status, path);
    if (typeof n === "number") total = (total ?? 0) + n;
  }
  return total;
}

// Returns the batch payload plus the contract-bearing anthropic-beta values the
// per-request bodies require (files-api / structured output), composed across
// items, so the caller can attach them to the batch CREATE request (encodeBody
// returns them per request; the batch submit otherwise sends
// only auth headers).
async function buildBatchBody(
  requests: ChatRequest[],
  provider: Provider,
  cfg: ProviderSpec,
  bc: BatchDef,
  options: SendOptions,
): Promise<{
  payload: Record<string, unknown>;
  betaHeaders: Record<string, string>;
}> {
  const items: Record<string, unknown>[] = [];
  const betaHeaders: Record<string, string> = {};
  for (let i = 0; i < requests.length; i++) {
    const { request: req, body: reqBody, headers: reqHeaders } = requests[i]!;
    if (reqHeaders["anthropic-beta"]) {
      betaHeaders["anthropic-beta"] = appendBeta(
        betaHeaders["anthropic-beta"] ?? "",
        reqHeaders["anthropic-beta"],
      );
    }
    if (options.caching) {
      await applyCaching(reqBody, provider, cfg, req.model, options);
    }
    if (bc.itemBodyField) {
      items.push({
        custom_id: `${BATCH_REQUEST_ID_PREFIX}${i}`,
        [bc.itemBodyField]: reqBody,
      });
    } else {
      items.push(reqBody);
    }
  }
  const payload = bc.requestWrapper
    ? { [bc.requestWrapper]: items }
    : { requests: items };
  return { payload, betaHeaders };
}

async function buildBatchJsonl(
  requests: ChatRequest[],
  provider: Provider,
  cfg: ProviderSpec,
  bc: BatchDef,
  options: SendOptions,
): Promise<Uint8Array> {
  const lines: string[] = [];
  for (let i = 0; i < requests.length; i++) {
    const { request: req, body: reqBody } = requests[i]!;
    if (options.caching) {
      await applyCaching(reqBody, provider, cfg, req.model, options);
    }
    lines.push(
      writeJson({
        custom_id: `${BATCH_REQUEST_ID_PREFIX}${i}`,
        method: "POST",
        url: bc.endpointPath,
        body: reqBody,
      }),
    );
  }
  return new TextEncoder().encode(lines.join("\n") + "\n");
}

async function uploadBatchFile(
  base: string,
  jsonl: Uint8Array,
  bc: BatchDef,
  headers: Record<string, string>,
  via: Pick<Provider, "name" | "timeoutMs" | "fetch">,
  signal?: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([jsonl]), "batch_input.jsonl");
  form.append("purpose", bc.filePurpose);

  const httpResp = await sendHTTP(
    base + "/v1/files",
    { method: "POST", headers, body: form, signal },
    via.timeoutMs,
    via.fetch,
  );
  const text = await httpResp.text();
  if (!httpResp.ok) {
    throw apiErrorFromReply(PROVIDERS[via.name], httpResp.status, httpResp.headers, text, "upload");
  }
  const raw: unknown = JSON.parse(text);
  const id = extractPath(raw, "id");
  if (!id) {
    throw new APIError({ provider: via.name, statusCode: 0, message: "batch file upload: empty file ID" });
  }
  return id;
}

// BatchSlot is one parsed result line waiting for its index.
interface BatchSlot {
  resp: PromptResponse;
  succeeded: boolean;
}

// parseBatchResults parses JSONL result sources into one Response per submitted
// request, at that request's index (BUG-072, HANDOFF-078).
//
// Providers return result lines in any order, so a line is placed by the request
// id at bc.resultKeyPath: BATCH_REQUEST_ID_PREFIX + N goes to index N. When one
// index appears twice, a line that succeeded replaces a failed one; a failed line
// never replaces a succeeded one; otherwise the later line follows the indexed
// slots.
//
// With a request count there are exactly count slots, and an id at or above the
// count follows them. Without one, slots run to the highest index seen. An index
// with no line is a failed item whose cause code is BATCH_SLOT_MISSING. Lines whose id has another form (a batch
// created outside llmkit) follow the indexed slots in file order, across sources
// in source order. A line that is not JSON cannot be placed and is skipped.
//
// When raw is true, a succeeded Response carries its decoded body on raw (the
// unwrapped inner body when resultBodyPath is set, otherwise the line); a failed
// Response carries the whole line; a missing slot carries none.
export function parseBatchResults(
  provider: string,
  sources: readonly string[],
  bc: BatchDef,
  raw: boolean,
  count?: number,
): PromptResponse[] {
  const slots: (BatchSlot | undefined)[] =
    count === undefined ? [] : new Array<BatchSlot | undefined>(count).fill(undefined);
  const unkeyed: PromptResponse[] = [];
  for (const data of sources) {
    for (const rawLine of data.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      let wrapper: unknown;
      try {
        wrapper = JSON.parse(line);
      } catch {
        continue;
      }
      const slot = parseBatchResultLine(provider, line, wrapper, bc, raw);

      let index = bc.resultKeyPath
        ? batchRequestIndex(extractPath(wrapper, bc.resultKeyPath))
        : undefined;
      if (index !== undefined && count !== undefined && index >= count) {
        index = undefined;
      }
      if (index === undefined) {
        unkeyed.push(slot.resp);
        continue;
      }
      while (slots.length <= index) slots.push(undefined);
      const existing = slots[index];
      if (existing === undefined || (slot.succeeded && !existing.succeeded)) {
        slots[index] = slot;
      } else if (existing.succeeded && !slot.succeeded) {
        // The request succeeded; a failed duplicate adds nothing.
      } else {
        unkeyed.push(slot.resp);
      }
    }
  }

  const out: PromptResponse[] = slots.map(
    (slot) =>
      slot?.resp ?? {
        parts: [],
        usage: {},
        state: "failed",
        cause: { code: BATCH_SLOT_MISSING, status: "", message: "" },
      },
  );
  return out.concat(unkeyed);
}

// parseBatchResultLine decodes one result line. The line succeeded when the value
// at bc.resultStatusPath is one of bc.resultSuccessValues (any value when the
// provider declares no status path) and its body decodes; its state is
// "succeeded". Every other line becomes a failed item (ADR-099 CRF-015): empty
// text, no finish reason or message, state "failed", and a cause whose status is
// the first reason path that resolves, whose code is that status's entry in
// bc.resultFailureCodes (BATCH_SLOT_ERROR when it has none), and whose message is
// the first message path that resolves. A line that succeeded but whose body
// does not decode keeps the decode error as its message (HANDOFF-105 F5).
function parseBatchResultLine(
  provider: string,
  line: string,
  wrapper: unknown,
  bc: BatchDef,
  raw: boolean,
): BatchSlot {
  const signalled =
    !bc.resultStatusPath ||
    bc.resultSuccessValues.includes(extractPath(wrapper, bc.resultStatusPath));
  let message = firstPath(wrapper, bc.resultMessagePaths);
  if (signalled) {
    // VERBATIM, not parse-navigate-re-stringify: the inner body is what ADR-085
    // captures the assistant turn from, and JSON.stringify of a parsed value has
    // already lost the source spacing and rewritten any integer past 2^53
    // through a double. Harmless while only scalars were read out of it; not
    // harmless once a payload is captured from the same bytes.
    const innerText = bc.resultBodyPath
      ? extractRawJsonPath(line, bc.resultBodyPath)
      : line;
    if (innerText !== undefined && innerText.startsWith("{")) {
      try {
        // ADR-076 SYM-004: the same reader the live send paths use. Batch is
        // Chat-Completions-only (ADR-055), so the empty wire shape selects the
        // provider's declared response paths, never the Responses output[] arm.
        const resp = decodeResponseRaw(
          provider as keyof typeof PROVIDERS,
          "",
          innerText,
          raw,
        );
        return { resp: { ...resp, state: "succeeded" }, succeeded: true };
      } catch (err) {
        // The provider says the request succeeded, but llmkit cannot read its
        // body: the item failed here, and the decode error is why.
        message = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const status = firstPath(wrapper, bc.resultReasonPaths);
  const failed: PromptResponse = {
    parts: [],
    usage: {},
    state: "failed",
    cause: {
      code: bc.resultFailureCodes[status] ?? BATCH_SLOT_ERROR,
      status,
      message,
    },
  };
  return { resp: attachRaw(failed, line, raw), succeeded: false };
}

// firstPath returns the value at the first path that resolves to a non-empty
// string, or "" when none does.
function firstPath(data: unknown, paths: readonly string[]): string {
  for (const path of paths) {
    const v = extractPath(data, path);
    if (v) return v;
  }
  return "";
}

// batchRequestIndex reads N out of the BATCH_REQUEST_ID_PREFIX + N id the SDK
// sends with request N. Any other id yields undefined.
function batchRequestIndex(id: string): number | undefined {
  if (!id.startsWith(BATCH_REQUEST_ID_PREFIX)) return undefined;
  const digits = id.slice(BATCH_REQUEST_ID_PREFIX.length);
  if (!/^[0-9]+$/.test(digits)) return undefined;
  const n = Number.parseInt(digits, 10);
  return Number.isSafeInteger(n) ? n : undefined;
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
