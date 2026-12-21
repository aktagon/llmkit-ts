// The options of one call (BUG-064). A call's options are an argument of
// that call and are never kept on a builder, because a builder is reused.

/**
 * CallOptions are the options of one call. Every call that sends a request
 * takes them as its last argument.
 */
export interface CallOptions {
  /**
   * Cancels this call. When the signal aborts, the request in flight stops and
   * the call rejects with the signal's reason; a stream throws it from the
   * loop that reads it. A signal that is already aborted rejects the call
   * before any request is sent.
   */
  signal?: AbortSignal;
}

// ListCallArgs are the arguments of a call that takes a list: the items as
// rest arguments, or one array of the items followed by the call options.
export type ListCallArgs<T> = T[] | [T[], CallOptions?];

// splitCallArgs returns the items and the call options of a list call. An
// item is never an array, so an array in first place is the array form.
export function splitCallArgs<T>(args: ListCallArgs<T>): [T[], CallOptions | undefined] {
  if (Array.isArray(args[0])) return [args[0], args[1] as CallOptions | undefined];
  return [args as T[], undefined];
}
