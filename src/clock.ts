// The one place the SDK reads the current time for a decision a test must
// repeat (ADR-113 decision 2: a `retry-after` header that holds a date).

let now: () => number = Date.now;

/** The current time in milliseconds since the Unix epoch. */
export function currentTimeMs(): number {
  return now();
}

/**
 * setClock replaces the function currentTimeMs reads, for a test. Called
 * with no argument it restores the system clock.
 */
export function setClock(fn: () => number = Date.now): void {
  now = fn;
}
