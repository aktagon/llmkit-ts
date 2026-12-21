// D2.2 (plan-018) — owns the runtime for *Text.stream.
//
// The bridge: the shared stream reader (../stream_reader.ts) takes an emit
// callback and resolves with a final Response when streaming completes. The
// typed-builder API exposes an AsyncIterable<string>. We adapt by running
// runStream concurrently with the iterator, parking chunks in an in-memory
// queue and waking the iterator when each chunk arrives.
//
// Cancellation: the consumer's `for await ... break` triggers the
// generator's `finally` block; we abort the AbortController, which aborts the
// fetch, the vendored parser and the body reader (ADR-111 TRB-006), so the
// producer task unwinds promptly. AbortError from a consumer-initiated abort
// is swallowed (clean cancellation); any other producer error is re-thrown to
// the consumer at the next pull.

import { PROVIDERS } from "../providers/providers.ts";
import { ValidationError } from "../errors.ts";
import { applyCaching } from "../caching.ts";
import { encodeChat, resolveChatProtocol, type SendOptions } from "../request.ts";
import { firePost, firePre } from "../middleware.ts";
import type { Event } from "../providers/middleware.ts";
import type { CallOptions } from "../call_options.ts";
import type {
  Provider,
  Request as PromptRequest,
  Response as PromptResponse,
} from "../types.ts";
import type { Text } from "./builders.ts";
import { buildPromptArgs } from "./text.ts";
import { chatModelListed } from "../model_lookup.ts";
import { openStream, readStream, streamResponse, streamSpec } from "../stream_reader.ts";

// Maximum chunks held in the bridge queue before the producer
// pauses. Matches Go chan(64) and Python asyncio.Queue(maxsize=64)
// for cross-SDK consistency. A hostile or buggy provider streaming
// faster than the consumer drains will block at this ceiling
// instead of growing the queue unboundedly.
const STREAM_QUEUE_MAX = 64;

async function runStream(
  provider: Provider,
  request: PromptRequest,
  protocol: string,
  onChunk: (text: string) => void | Promise<void>,
  options: SendOptions = {},
): Promise<PromptResponse> {
  const baseCfg = PROVIDERS[provider.name];
  if (!baseCfg) {
    throw new ValidationError("provider", `unknown: ${provider.name}`);
  }
  if (!provider.apiKey) {
    throw new ValidationError("apiKey", "required");
  }
  // ADR-055: a non-default protocol (Responses) overrides the endpoint and
  // wire shape, and the wire shape selects the stream facts (HANDOFF-087).
  const cfg = resolveChatProtocol(baseCfg, protocol);
  const spec = streamSpec(provider.name, cfg);

  const { request: prepared, body, headers: content } = encodeChat(provider, cfg, request);

  const baseEvent: Event = {
    op: "llm_request",
    phase: "pre",
    provider: provider.name,
    model: prepared.model,
    modelUnlisted: !chatModelListed(provider.name, prepared.model),
  };
  const veto = firePre(options.middleware, baseEvent);
  if (veto) throw veto;
  const start = performance.now();

  try {
    // The stream body carries the same caching as the one-shot body (Go's
    // promptStream; HANDOFF-105 R3b).
    if (options.caching) {
      await applyCaching(body, provider, cfg, prepared.model, options);
    }
    const stream = await openStream(provider, cfg, spec, prepared.model, body, content, options);
    const chunks: string[] = [];
    const outcome = await readStream(
      stream,
      spec,
      async (text) => {
        chunks.push(text);
        await onChunk(text);
      },
      options.signal,
    );
    const result = streamResponse(provider.name, spec, outcome, chunks.join(""));
    firePost(options.middleware, {
      ...baseEvent,
      usage: result.usage,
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

/**
 * Trailing-handle stream wrapper. Iterate via `for await ... of` to
 * consume chunks; after iteration completes, `response()` returns the
 * accumulated `Response` (with token counts), and `error()` returns any
 * terminal error.
 *
 * @example
 *   const stream = c.text.system("...").stream("hi");
 *   for await (const chunk of stream) process.stdout.write(chunk);
 *   const resp = stream.response();
 *   console.log(resp?.usage);
 */
export class TextStream implements AsyncIterable<string> {
  #provider: Provider;
  #request: PromptRequest;
  #protocol: string;
  #options: SendOptions;
  // The abort signal of the stream call that made this object (BUG-064).
  #signal: AbortSignal | undefined;
  #resp: PromptResponse | null = null;
  #err: Error | null = null;

  /** @internal */
  constructor(b: Text, msg: string, call?: CallOptions) {
    const { provider, request, options } = buildPromptArgs(b, msg);
    this.#signal = call?.signal;
    this.#provider = provider;
    this.#request = request;
    this.#protocol = b._protocol;
    this.#options = options;
  }

  /** Accumulated response (text + token counts) once iteration ends. */
  response(): PromptResponse | null {
    return this.#resp;
  }

  /** Terminal error, if any. */
  error(): Error | null {
    return this.#err;
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return bridge<string, PromptResponse>(
      (push, signal) =>
        runStream(this.#provider, this.#request, this.#protocol, push, { ...this.#options, signal }),
      (resp, err) => {
        if (this.#resp === null) this.#resp = resp;
        if (this.#err === null) this.#err = err;
      },
      false,
      this.#signal,
    );
  }
}

export function textStream(b: Text, msg: string, call?: CallOptions): TextStream {
  return new TextStream(b, msg, call);
}

/**
 * bridge runs `produce` concurrently with the consumer's iteration. Each item
 * the producer pushes is parked in a queue of at most STREAM_QUEUE_MAX items
 * and handed to the consumer in order. When the producer finishes, its result
 * or error goes to `settle`, and an error is thrown to the consumer.
 *
 * When the consumer stops early, the producer's signal aborts. A push that
 * waits for room, or comes after the stop, then throws the abort reason, so
 * the producer stops at its next push; the fetch and the body reader see the
 * same signal. The consumer's break returns after the producer has unwound.
 * AbortError from that stop is clean cancellation, not an error.
 *
 * With `handover`, a push returns only once the consumer has taken the item:
 * it asked for the next one. The producer never runs ahead of the consumer,
 * so a stop at an item means the work after that item never starts. The
 * agent stream uses it; Text.stream keeps the queue.
 *
 * `callSignal` is the caller's abort signal (BUG-064). The producer's signal
 * aborts with it, and the abort reason is thrown to the consumer: the caller
 * cancelled the call, which is an error, unlike the consumer's own stop.
 */
export async function* bridge<T, R>(
  produce: (push: (item: T) => Promise<void>, signal: AbortSignal) => Promise<R>,
  settle: (result: R | null, err: Error | null) => void,
  handover = false,
  callSignal?: AbortSignal,
): AsyncGenerator<T, void, undefined> {
  const ac = new AbortController();
  const signal = callSignal ? AbortSignal.any([ac.signal, callSignal]) : ac.signal;
  const queue: T[] = [];
  let consumerWaiter: (() => void) | null = null;
  let producerWaiter: (() => void) | null = null;
  // An item yielded to the consumer that it has not taken yet.
  let inHand = false;
  let done = false;
  let error: Error | null = null;
  let result: R | null = null;

  const wakeConsumer = () => {
    const w = consumerWaiter;
    consumerWaiter = null;
    w?.();
  };
  const wakeProducer = () => {
    const w = producerWaiter;
    producerWaiter = null;
    w?.();
  };
  const push = async (item: T): Promise<void> => {
    signal.throwIfAborted();
    queue.push(item);
    wakeConsumer();
    while (queue.length >= STREAM_QUEUE_MAX || (handover && (queue.length > 0 || inHand))) {
      await new Promise<void>((resolve) => {
        producerWaiter = resolve;
      });
      signal.throwIfAborted();
    }
  };

  const settled = produce(push, signal).then(
    (r) => {
      result = r;
      done = true;
      wakeConsumer();
    },
    (err) => {
      // Consumer-initiated abort is clean cancellation, not an error. The
      // caller's abort is an error, whatever its reason is named.
      if (callSignal?.aborted || !(err instanceof Error) || err.name !== "AbortError") {
        error = err instanceof Error ? err : new Error(String(err));
      }
      done = true;
      wakeConsumer();
    },
  );

  try {
    while (true) {
      if (queue.length > 0) {
        const item = queue.shift() as T;
        wakeProducer();
        inHand = true;
        yield item;
        // The consumer asked for the next item: it has taken this one.
        inHand = false;
        wakeProducer();
        continue;
      }
      if (done) {
        if (error) throw error;
        return;
      }
      await new Promise<void>((resolve) => {
        consumerWaiter = resolve;
      });
    }
  } finally {
    if (!done) {
      ac.abort();
      wakeProducer();
      // The consumer's break returns once the producer has unwound, so what
      // the producer leaves behind (an agent's unsaved turns) is in place.
      await settled;
    }
    // Iteration ended (normal completion, error, or break): publish whatever
    // the producer produced to the trailing-handle slots.
    settle(result, error);
  }
}
