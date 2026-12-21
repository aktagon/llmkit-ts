// The one fetch every provider send path goes through (BUG-062). `timeoutMs`
// (Client.timeout) bounds how long the SDK waits for the NEXT bytes from the
// provider: the response headers, then every gap between body chunks. The
// timer runs only while a read is pending, so a long healthy stream never
// times out. 0 disables it; undefined (a Provider built by hand, e.g. to
// resume a handle across processes) takes DEFAULT_TIMEOUT_MS. On expiry the request aborts and the
// pending fetch / body read rejects with a DOMException named "TimeoutError",
// the same error AbortSignal.timeout raises. A caller's own signal still
// aborts the request; the two compose with AbortSignal.any.

import { DEFAULT_TIMEOUT_MS } from "./builders/builders.ts";
import type { FetchFunction } from "./types.ts";

// baseUrlOverride is the caller's base URL (Client.baseURL) with trailing
// slashes removed, or "" when unset. Every request URL is built as base +
// endpoint and every endpoint starts with "/", so a base that ends in "/"
// would otherwise send "//" (BUG-064). Every sender reads the override here.
export function baseUrlOverride(provider: { baseUrl?: string }): string {
  return (provider.baseUrl ?? "").replace(/\/+$/, "");
}

// Statuses that must not carry a body; new Response() throws on them.
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

// VULN-001: Bun's fetch rejects a transport failure (refused, DNS, TLS) with
// an error whose `path` property holds the full request URL. No catalogued
// provider puts the API key in the URL; dropping the property keeps the URL
// out of logs if one ever does. Message, code and errno stay.
function redactFetchError(err: unknown): unknown {
  if (err !== null && typeof err === "object" && "path" in err) {
    delete (err as { path?: unknown }).path;
  }
  return err;
}

// ADR-112 decision 6: a function the caller supplied (Client.httpClient) may
// put the request URL in the message of the error it throws, and a caller's
// base URL can hold a secret in its path or query. The URL is replaced with
// its host name in the message and the stack; the error object stays the same
// one, so a caller's abort reason keeps its identity.
function redactSuppliedFetchError(err: unknown, url: string): unknown {
  let hostname: string;
  let href: string;
  try {
    const parsed = new URL(url);
    hostname = parsed.hostname;
    href = parsed.href;
  } catch {
    return redactFetchError(err);
  }
  const strip = (text: string) => text.replaceAll(url, hostname).replaceAll(href, hostname);
  if (typeof err === "string") return strip(err);
  if (err === null || typeof err !== "object") return err;
  for (const key of ["message", "stack"] as const) {
    const value = (err as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    const stripped = strip(value);
    if (stripped === value) continue;
    // DOMException declares message on its prototype as a getter; an own
    // property takes its place.
    Object.defineProperty(err, key, { value: stripped, writable: true, configurable: true });
  }
  return redactFetchError(err);
}

async function fetchRedacted(
  url: string,
  init: RequestInit,
  fetchFn: FetchFunction | undefined,
): Promise<Response> {
  if (fetchFn) {
    try {
      return await fetchFn(url, init);
    } catch (err) {
      throw redactSuppliedFetchError(err, url);
    }
  }
  try {
    return await fetch(url, init);
  } catch (err) {
    throw redactFetchError(err);
  }
}

// sendHTTP sends one provider request. `fetchFn` is the function the caller
// supplied with Client.httpClient (Provider.fetch); when unset the request
// goes to the global fetch. Either way the function receives `init` with the
// timeout's signal composed with the caller's, so both reach it unchanged.
export async function sendHTTP(
  url: string,
  init: RequestInit,
  timeoutMs: number | undefined,
  fetchFn?: FetchFunction,
): Promise<Response> {
  const ms = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (ms <= 0) return fetchRedacted(url, init, fetchFn);

  const ctl = new AbortController();
  const signal = init.signal ? AbortSignal.any([init.signal, ctl.signal]) : ctl.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectPendingRead: ((err: unknown) => void) | undefined;
  const arm = () => {
    timer = setTimeout(() => {
      const err = new DOMException(
        `no response bytes from the provider for ${ms} ms`,
        "TimeoutError",
      );
      ctl.abort(err);
      rejectPendingRead?.(err);
    }, ms);
  };
  const disarm = () => clearTimeout(timer);

  arm();
  let resp: Response;
  try {
    resp = await fetchRedacted(url, { ...init, signal }, fetchFn);
  } finally {
    disarm();
  }
  if (!resp.body || NULL_BODY_STATUS.has(resp.status)) return resp;

  // Re-wrap the body so each read re-arms the timer. A read that races the
  // timer rejects through `stalled` even if the runtime does not propagate the
  // abort into an in-flight body read.
  const reader = resp.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const stalled = new Promise<never>((_, reject) => {
        rejectPendingRead = reject;
      });
      arm();
      try {
        const chunk = await Promise.race([reader.read(), stalled]);
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } finally {
        disarm();
        rejectPendingRead = undefined;
      }
    },
    cancel(reason) {
      disarm();
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
  });
}
