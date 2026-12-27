import type { CallStep } from "./providers/providers.ts";
import type { VideoResponse } from "./structs.ts";

/** The fields an `APIError` is built from. */
export interface APIErrorInit {
  /** The provider's name, for example "anthropic". */
  provider: string;
  /** The HTTP status; 0 when no HTTP reply is behind the error. */
  statusCode: number;
  /** The provider's message text; `HTTP <status>`, for example `HTTP 502`, when no message can be read. Never the reply body. */
  message: string;
  /** Defaults to false. */
  retryable?: boolean;
  /** The reply body as received. Defaults to "". */
  body?: string;
  /** The provider's error type, when the reply carried one. */
  type?: string;
  /** The provider's error reason, when the reply carried one. */
  reason?: string;
  /** The wait the reply named before a retry, in milliseconds. */
  retryAfterMs?: number;
  /**
   * Names the stated catalogue facts a rejected request for a listed model
   * contradicts, for example "catalogue: heygen/heygen-video-1 lists no last
   * frame". Set only on a 400 or 422 reply.
   */
  hint?: string;
  /** The request the error answers, for a request of a job or file call. */
  step?: CallStep;
}

/**
 * APIError reports a provider's error. Go, TypeScript and Rust carry the
 * same fields.
 *
 *   try { await client.text.prompt("hi") } catch (err) {
 *     if (err instanceof APIError && err.retryable) {
 *       const waitMs = err.retryAfterMs ?? 2000;
 *     }
 *   }
 *
 * `message` is the provider's message text, then "; " and the hint when a
 * hint is set. `body` is the reply body as received and "" when there was
 * none. It is not enumerable, so `console.log` and `JSON.stringify` do not
 * print it: a reply body can repeat parts of the request. `retryAfterMs` is
 * absent when the reply named no wait, and 0 when the reply said to retry
 * now.
 *
 * `step` names the request the error answers when the call can send more
 * than one kind of request: a video, transcription or batch job, or a file
 * upload. A video `wait()`, for example, sends a status check, then for some
 * providers a file lookup, a download and a delete. It is absent for every
 * other call, such as a chat prompt. Like `body` it is not enumerable. A
 * later minor version may add values, so branch with a default; a `never`
 * exhaustiveness check stops compiling when a value is added. The set of
 * steps one call can return is not fixed: a provider can gain or lose a
 * request.
 *
 *   if (err instanceof APIError && err.statusCode === 404) {
 *     if (err.step === "poll") { ... }          // the job is gone
 *     else if (err.step === "download") { ... } // check the status again
 *     else { ... }                              // a step this code does not know
 *   }
 */
export class APIError extends Error {
  readonly provider: string;
  readonly statusCode: number;
  readonly retryable: boolean;
  declare readonly body: string;
  declare readonly type?: string;
  declare readonly reason?: string;
  declare readonly retryAfterMs?: number;
  declare readonly hint?: string;
  declare readonly step?: CallStep;

  constructor(init: APIErrorInit) {
    super(init.hint ? `${init.message}; ${init.hint}` : init.message);
    this.name = "APIError";
    this.provider = init.provider;
    this.statusCode = init.statusCode;
    this.retryable = init.retryable ?? false;
    Object.defineProperty(this, "body", { value: init.body ?? "", enumerable: false });
    if (init.type !== undefined) this.type = init.type;
    if (init.reason !== undefined) this.reason = init.reason;
    if (init.retryAfterMs !== undefined) this.retryAfterMs = init.retryAfterMs;
    if (init.hint !== undefined) this.hint = init.hint;
    if (init.step !== undefined) Object.defineProperty(this, "step", { value: init.step, enumerable: false });
  }
}

/** The ways a stream can fail on its own terms, apart from an API error. */
export type StreamErrorKind = "too_large" | "incomplete" | "malformed";

/**
 * StreamError reports a stream that could not be read to a complete turn.
 * Branch on `kind`:
 *
 * - `"too_large"`: the stream passed a 16 MiB limit, either on the bytes
 *   received without a complete event or on the size of the rebuilt turn.
 * - `"incomplete"`: the stream ended before the provider's end-of-stream
 *   signal arrived.
 * - `"malformed"`: the stream's fragments do not form one turn, for example
 *   two different values for a field that is sent once.
 *
 *   try { for await (const ev of bot.stream("hi")) { ... } } catch (e) {
 *     if (e instanceof StreamError && e.kind === "incomplete") { ... }
 *   }
 */
export class StreamError extends Error {
  constructor(
    public readonly kind: StreamErrorKind,
    message: string,
  ) {
    super(`stream ${kind}: ${message}`);
    this.name = "StreamError";
  }
}

export class ValidationError extends Error {
  constructor(
    public readonly field: string,
    message: string,
  ) {
    super(`${field}: ${message}`);
    this.name = "ValidationError";
  }
}

// PollTimeoutError is the typed error a blocking wait() / waitBatch() throws when
// the deadline backstop fires (ADR-063 POLL-008). Branch on it with `instanceof`:
//
//   try { await handle.wait() } catch (e) {
//     if (e instanceof PollTimeoutError) { /* the job may still be running — poll
//        the handle later, or raise pollTimeoutMs */ }
//   }
//
// It is reachable only from wait()/waitBatch(), never from poll(): a single poll()
// is one round-trip and never times out. Provider-reported failures are NOT this
// error — branch on them via poll()'s JobStatus.cause.
export class PollTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PollTimeoutError";
  }
}

// VideoDeleteError reports that VideoHandle.wait() has the finished video but
// could not delete the provider's stored job (HANDOFF-109). wait() rejects
// with it instead of resolving, so `video` carries the finished video and
// the caller still has it:
//
//   try { resp = await handle.wait() } catch (e) {
//     if (e instanceof VideoDeleteError) { resp = e.video /* job e.id is still stored */ }
//   }
//
// `cause` is the delete call's error (an APIError for a 4xx/5xx reply).
export class VideoDeleteError extends Error {
  constructor(
    public readonly id: string,
    public readonly video: VideoResponse,
    cause: unknown,
  ) {
    super(
      `video delete: stored job ${id} was not deleted: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "VideoDeleteError";
  }
}
