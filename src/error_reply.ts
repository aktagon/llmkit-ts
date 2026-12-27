// The one function that turns an HTTP reply into an APIError (ADR-113
// decision 4). Every send path calls apiErrorFromReply for a reply whose
// status is not 2xx, so every call type reports the same fields.

import { currentTimeMs } from "./clock.ts";
import { APIError, type APIErrorInit } from "./errors.ts";
import { extractRaw } from "./paths.ts";
import type { CallStep, ProviderSpec } from "./providers/providers.ts";

/** The provider facts apiErrorFromReply reads. */
export type ErrorReplySpec = Pick<
  ProviderSpec,
  "name" | "errorMessagePath" | "errorTypePath" | "errorReasonPath" | "retryableHeader"
>;

/**
 * apiErrorFromReply builds the APIError for a provider's reply. `message`,
 * `type` and `reason` are read from the body at the provider's error paths;
 * a body that is not a JSON object, an empty body, and a message path that is
 * absent or holds an object, an array, null or empty text give `HTTP <status>`
 * as the message, for example `HTTP 502`. The body is never the message,
 * because the message is printed. `retryable` is the reply's value for the provider's
 * retryable header when it is `true` or `false`, and otherwise true for 429
 * and for 500 and above. `retryAfterMs` is read by parseRetryAfterMs. `step`
 * is the request the reply answers, for a request of a job or file call; a
 * call that is none, such as a chat prompt, passes none.
 */
export function apiErrorFromReply(
  cfg: ErrorReplySpec,
  status: number,
  headers: Headers,
  body: string,
  step?: CallStep,
): APIError {
  const init: APIErrorInit = {
    provider: cfg.name,
    statusCode: status,
    message: `HTTP ${status}`,
    body,
    retryable: status === 429 || status >= 500,
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = undefined;
  }
  if (parsed !== null && typeof parsed === "object") {
    const message = textAt(parsed, cfg.errorMessagePath);
    if (message) init.message = message;
    const type = textAt(parsed, cfg.errorTypePath);
    if (type) init.type = type;
    const reason = textAt(parsed, cfg.errorReasonPath);
    if (reason) init.reason = reason;
  }

  if (cfg.retryableHeader) {
    const value = headers.get(cfg.retryableHeader)?.trim();
    if (value === "true") init.retryable = true;
    else if (value === "false") init.retryable = false;
  }

  const retryAfterMs = parseRetryAfterMs(headers);
  if (retryAfterMs !== undefined) init.retryAfterMs = retryAfterMs;
  if (step !== undefined) init.step = step;

  return new APIError(init);
}

// textAt returns the text at a path of the reply, or "" when the path is
// empty or holds no text. An object or an array is not a message.
function textAt(parsed: unknown, path: string): string {
  const raw = path ? extractRaw(parsed, path) : undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return "";
}

const DECIMAL = /^\d+(\.\d+)?$/;

/**
 * parseRetryAfterMs reads the wait a reply names before a retry, in
 * milliseconds: `retry-after-ms` (milliseconds), then `retry-after` (seconds,
 * which may have a fraction, or an HTTP date read against currentTimeMs). A
 * value that cannot be read, and a date in the past, give no wait; the next
 * header is then read. `0` is a wait of zero. The result is rounded to a
 * whole millisecond.
 */
export function parseRetryAfterMs(headers: Headers): number | undefined {
  const ms = headers.get("retry-after-ms")?.trim();
  if (ms !== undefined && DECIMAL.test(ms)) return Math.round(Number(ms));

  const value = headers.get("retry-after")?.trim();
  if (value === undefined) return undefined;
  if (DECIMAL.test(value)) return Math.round(Number(value) * 1000);
  const at = parseHttpDate(value);
  if (at === undefined) return undefined;
  const wait = Math.round(at - currentTimeMs());
  return wait < 0 ? undefined : wait;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The preferred HTTP date format (RFC 9110 section 5.6.7, IMF-fixdate), for
// example "Mon, 21 Dec 2026 12:00:07 GMT". Date.parse is not used: it reads
// many other texts as dates.
const IMF_FIXDATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;

function parseHttpDate(value: string): number | undefined {
  const m = IMF_FIXDATE.exec(value);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[2]!);
  if (month < 0) return undefined;
  const at = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(at) ? undefined : at;
}
