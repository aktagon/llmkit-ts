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

/**
 * sameOrigin reports whether `targetUrl` is an absolute http or https URL
 * with the same origin (scheme, host and port) as `calledUrl`. URL.origin
 * lowercases the host and drops a default port. A URL that does not parse is
 * never the same origin.
 *
 * It is the one origin rule of the SDK, used in two places. A URL that a
 * provider's reply names gets the provider's auth headers only on the origin
 * the SDK just called (sameOriginHeaders in builders/video.ts, BUG-128). The
 * default client follows a redirect only to the origin of the request that
 * was redirected, and the video download keeps its headers only on a hop to
 * the same origin (fetchOnOrigin, ADR-112 Amendment 1).
 * @internal
 */
export function sameOrigin(calledUrl: string, targetUrl: string): boolean {
  let called: URL;
  let target: URL;
  try {
    called = new URL(calledUrl);
    target = new URL(targetUrl);
  } catch {
    return false;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  return target.origin === called.origin;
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
  dropHeadersOffOrigin: boolean,
): Promise<Response> {
  if (fetchFn) {
    try {
      return await fetchFn(url, init);
    } catch (err) {
      throw redactSuppliedFetchError(err, url);
    }
  }
  try {
    return await fetchOnOrigin(url, init, dropHeadersOffOrigin);
  } catch (err) {
    throw redactFetchError(err);
  }
}

// The redirect statuses of the fetch standard.
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
// The same limit Go's net/http and reqwest apply by default.
const MAX_REDIRECTS = 10;
// Headers that describe a body. They are removed when a redirect drops it.
const BODY_HEADERS = ["content-encoding", "content-language", "content-location", "content-type", "content-length"];

// fetchOnOrigin is the default client (ADR-112 Amendment 1): the global
// fetch, which follows a redirect only when the target has the origin of the
// request that was redirected (sameOrigin). Each hop is compared with the hop
// before it, so no hop leaves the origin of the request before it.
//
// The runtime's own redirect following drops Authorization and cookies on a
// change of origin and keeps every other header, so a custom key header such
// as x-api-key would reach the other host (observed with Bun 1.4.4 and Node
// 26). fetch therefore runs with redirect "manual" and this function follows
// each hop: 303, and 301 or 302 on a POST, become a GET with no body; 307 and
// 308 repeat the method and the body.
//
// A redirect to another origin rejects with a TypeError, the class fetch
// rejects with for a network failure. The message names the status and the
// target's origin. It never holds the target's path or query, or a header.
//
// The video download step sets dropHeadersOffOrigin, and no other call does
// (ADR-112 Amendment 1, HTTP-012). A provider may redirect a download to a
// storage host on purpose, so that redirect is followed. The hop that leaves
// the origin and every later hop go out with no request header, also a hop
// that returns to the first origin.
// A function the caller supplies (Client.httpClient) does not come here.
async function fetchOnOrigin(url: string, init: RequestInit, dropHeadersOffOrigin: boolean): Promise<Response> {
  let current = url;
  let hop: RequestInit = { ...init, redirect: "manual" };
  for (let followed = 0; ; followed++) {
    const resp = await fetch(current, hop);
    if (resp.type === "opaqueredirect") {
      // A browser hides the status and the target of a manual redirect, so
      // the origin cannot be compared.
      throw new TypeError(
        "redirect refused: the runtime does not show where the redirect leads; " +
          "supply a fetch function with Client.httpClient to follow it",
      );
    }
    const location = REDIRECT_STATUS.has(resp.status) ? resp.headers.get("location") : null;
    if (location === null) return resp;
    await resp.body?.cancel();
    if (followed >= MAX_REDIRECTS) {
      throw new TypeError(`stopped after ${MAX_REDIRECTS} redirects`);
    }
    let target: URL;
    try {
      target = new URL(location, current);
    } catch {
      throw new TypeError(`redirect refused: status ${resp.status} names a location that is not a URL`);
    }
    if (!sameOrigin(current, target.href)) {
      if (!dropHeadersOffOrigin) {
        throw new TypeError(
          `redirect refused: status ${resp.status} names another origin (${target.protocol}//${target.host}); ` +
            "llmkit's default client follows a redirect only on the origin it called",
        );
      }
      hop = { ...hop, headers: undefined };
    }
    const method = (hop.method ?? "GET").toUpperCase();
    const toGet =
      resp.status === 303 ? method !== "GET" && method !== "HEAD" : resp.status !== 307 && resp.status !== 308 && method === "POST";
    if (toGet) {
      const headers = new Headers(hop.headers);
      for (const name of BODY_HEADERS) headers.delete(name);
      hop = { ...hop, method: "GET", body: undefined, headers };
    }
    current = target.href;
  }
}

// sendHTTP sends one provider request. `fetchFn` is the function the caller
// supplied with Client.httpClient (Provider.fetch); when unset the request
// goes to the global fetch, which then follows a redirect only on the origin
// it called (fetchOnOrigin). Either way the function receives `init` with the
// timeout's signal composed with the caller's, so both reach it unchanged.
// `dropHeadersOffOrigin` is for the video download step only: the default
// client then follows a redirect to another origin and sends no headers
// there (fetchOnOrigin).
export async function sendHTTP(
  url: string,
  init: RequestInit,
  timeoutMs: number | undefined,
  fetchFn?: FetchFunction,
  dropHeadersOffOrigin = false,
): Promise<Response> {
  const ms = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (ms <= 0) return fetchRedacted(url, init, fetchFn, dropHeadersOffOrigin);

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
    resp = await fetchRedacted(url, { ...init, signal }, fetchFn, dropHeadersOffOrigin);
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
