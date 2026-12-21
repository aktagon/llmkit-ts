// Owns the `Text.batch` terminal + BatchHandle.wait/poll translation. Batch
// is a text execution mode (parallel to `stream`): `c.text.<config>.batch(...)`
// queues the batch and returns a BatchHandle without blocking. The blocking
// one-liner is the explicit compose `(await c.text.batch(...)).wait()` — there
// is no blocking-sugar terminal. The legacy free functions (`submitBatch`,
// `waitBatch`) are reachable only as internal helpers imported from batch.ts.
//
// BatchHandle is promoted from a plain interface (legacy types.ts) to a
// class here so the typed-builder API can offer `.wait()` as a method —
// matching Go's `BatchHandle.Wait` value-receiver shape. The class fields
// (`id`, `provider`) preserve the legacy data shape, so a plain object
// returned by the internal `submitBatch` can be wrapped via `new BatchHandle`
// without conversion.
//
// AJU-007: BatchHandle is deliberately NOT a thenable / PromiseLike — it has
// no `then` method, so a stray `await handle` or Promise.all cannot silently
// run a minutes-long job. The blocking path is the explicit `.wait()`.

import {
  pollBatch as runPollBatch,
  submitBatch as runSubmitBatch,
  waitBatch as runWaitBatch,
  type BatchOptions,
} from "../batch.ts";
import type { JobStatus } from "../job.ts";
import { ValidationError } from "../errors.ts";
import type { SendOptions } from "../request.ts";
import { splitCallArgs, type ListCallArgs } from "../call_options.ts";
import type { Provider, Request, Response } from "../types.ts";
import type { Text } from "./builders.ts";
import { buildPromptArgs, textProvider, textSendOptions } from "./text.ts";

export class BatchHandle {
  id: string;
  provider: Provider;
  /** ADR-014: remembered so handle.wait() inherits the .raw() opt-in
   * the user set on the *Text builder that produced the handle. */
  raw: boolean;

  constructor(id: string, provider: Provider, raw: boolean = false) {
    this.id = id;
    this.provider = provider;
    this.raw = raw;
  }

  /**
   * wait polls the batch lifecycle until completion and returns one Response
   * per prompt, at the prompt's index. Each Response has state "succeeded" or
   * "failed" (ADR-099 CRF-015). A failed request keeps its slot: empty text, no
   * finishReason or finishMessage, and a cause with the provider's failure
   * status ("errored", "batch_expired", an error code), its typed code
   * ("expired", "cancelled", "error"; BATCH_SLOT_ERROR when the status has no
   * entry) and the provider's error message. A request with no result line has
   * cause.code BATCH_SLOT_MISSING. Results
   * whose request id is not one this SDK assigned (a batch created elsewhere,
   * resumed by ID) follow the indexed ones in file order.
   */
  async wait(options: BatchOptions = {}): Promise<Response[]> {
    return await runWaitBatch(
      { id: this.id, provider: this.provider },
      { ...options, raw: options.raw ?? this.raw },
    );
  }

  /**
   * poll performs exactly ONE provider round-trip and returns the normalized
   * JobStatus (ADR-063 POLL-001) — the non-blocking primitive for callers driving
   * their own poll loop from an orchestrator (Temporal, a queue, cron). When the
   * batch has completed, JobStatus.result carries the ordered responses (the
   * two-hop result fetch is performed inline); a provider-reported terminal
   * failure yields state "failed" with the status on JobStatus.cause; otherwise
   * state is "running". Honors this.raw like wait(), and is safe on a
   * reconstituted handle (ADR-014 cross-process resume; POLL-005).
   */
  async poll(options: BatchOptions = {}): Promise<JobStatus<Response[]>> {
    return await runPollBatch(
      { id: this.id, provider: this.provider },
      { ...options, raw: options.raw ?? this.raw },
    );
  }
}

// Per-prompt Request slice. Each prompt is one Request built by the same
// buildPromptArgs as the single-prompt path, so every chain field (model,
// system, schema, options) lands identically on every queued request
// (ADR-012 REQ-PROP-003, ADR-098 RQC-001). The send options are the chain's
// caching, middleware and raw.
function batchInputs(
  b: Text,
  prompts: string[],
  signal: AbortSignal | undefined,
): { provider: Provider; requests: Request[]; options: SendOptions } {
  // ADR-055: Protocol (e.g. Responses) is prompt-only in slice 1. Reject a
  // non-default protocol loudly rather than silently sending a Chat
  // Completions batch (uniform across the four SDKs).
  if (b._protocol) {
    throw new ValidationError(
      "protocol",
      "protocol (e.g. Responses) is only supported on the prompt terminal, not batch",
    );
  }
  const requests = prompts.map((p) => buildPromptArgs(b, p).request);
  return { provider: textProvider(b), requests, options: textSendOptions(b, { signal }) };
}

// The single batch terminal on the Text builder: c.text.<config>.batch(...).
// Queues the batch and returns a BatchHandle without blocking; the chain's
// .raw() opt-in is remembered on the handle so handle.wait()/poll() honor it
// (ADR-014). The blocking one-liner is the compose (await batch(...)).wait().
export async function textBatch(
  b: Text,
  ...args: ListCallArgs<string>
): Promise<BatchHandle> {
  const [prompts, call] = splitCallArgs(args);
  const { provider, requests, options } = batchInputs(b, prompts, call?.signal);
  const legacy = await runSubmitBatch(provider, requests, options);
  return new BatchHandle(legacy.id, legacy.provider, !!b._raw);
}
