// WHATWG raw SSE parser. This file imports nothing, so another project can copy
// it unchanged. `index.ts` re-exports it as the package's public API.

export interface RawSseEvent {
  event: string;
  data: string;
  lastEventId: string;
  retry: number | null;
}

/**
 * Terminal state of the raw parser.
 *
 * `"failed"` is reserved and this parser never returns it: `finish()` yields
 *
 * `sse:Failed` with `sse:parserReachable false`, which keeps it out of the
 * TLA+ model's `TerminalStates` and out of the generated `SseTerminalState`
 * that fixtures are validated against. It stays in this union because the
 * reservation is public API surface, so widening it later would be a breaking
 * change while narrowing now costs nothing.
 *
 * The normalizing parser's `"failed"` is a different concept; see
 * `ProviderTerminalState`.
 */
export type TerminalState = "eof" | "aborted" | "failed";

const ASCII_DIGITS = /^[0-9]+$/;
const HAS_NULL = /\x00/;

export class RawSseParser {
  // ignoreBOM: true despite the name. The option means "leave U+FEFF in the
  // decoded text", and the default false means "consume it silently", so the
  // default made the decoder strip one BOM and #consume strip a second. The
  // Rust target has no decoder-level BOM layer, so a stream opening with two
  // BOMs produced an event there and nothing here (BUG-001). One strip per
  // stream is WHATWG's rule and #consume is where it lives.
  #decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  #bomStripped = false;
  #lineBuffer = "";
  #pendingCR = false;

  #eventTypeBuffer = "";
  #dataBuffer = "";
  #lastEventId = "";
  #retryValue: number | null = null;
  #retryChanged = false;

  #terminal: TerminalState | null = null;

  /**
   * Feed a chunk of bytes. Returns events completed by blank-line dispatch
   * during this call. Empty input, or input received after the parser
   * terminated, returns an empty array.
   *
   * @remarks
   * **This parser sets no memory ceiling, and the caller owns it.** The line
   * buffer is drained only by a line terminator and the data buffer only by a
   * blank line, so a stream withholding either grows the corresponding buffer
   * for as long as you keep feeding. No malformed input is required.
   *
   * Bound it at the call site: count bytes fed, reset the count whenever this
   * method returns a non-empty array, and call {@link RawSseParser.abort} past
   * your ceiling. One counter covers both growing buffers, because dispatch
   * requires an empty line buffer and empties the data buffer. It does not
   * cover the last-event-ID buffer, which WHATWG requires to persist across
   * events, so the bound is the ceiling plus one line.
   *
   * The package README carries the full recipe and a suggested ceiling. The
   * decision to ship no ceiling, and the alternatives rejected, are ADR 0009 in
   * the project repository.
   */
  feed(bytes: Uint8Array): RawSseEvent[] {
    if (this.#terminal !== null) return [];
    const text = this.#decoder.decode(bytes, { stream: true });
    if (text.length === 0) return [];
    return this.#consume(text);
  }

  finish(): TerminalState {
    if (this.#terminal !== null) return this.#terminal;
    this.#decoder.decode();
    this.#terminal = "eof";
    return "eof";
  }

  // No reason parameter. One was accepted here, never read, and had no way to
  // be read back: nothing stored it and no terminal state had a field for it.
  // The Rust twin never grew it, so the two targets disagreed about the shape
  // of a public method for no behavioural reason (BUG-012). Carrying an abort
  // cause through to the terminal state is a real feature and a different
  //
  // ProviderTerminalState, and the fixture schema.
  abort(): TerminalState {
    if (this.#terminal !== null) return this.#terminal;
    this.#terminal = "aborted";
    return "aborted";
  }

  reset(): void {
    this.#decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
    this.#bomStripped = false;
    this.#lineBuffer = "";
    this.#pendingCR = false;
    this.#eventTypeBuffer = "";
    this.#dataBuffer = "";
    this.#lastEventId = "";
    this.#retryValue = null;
    this.#retryChanged = false;
    this.#terminal = null;
  }

  #consume(text: string): RawSseEvent[] {
    const events: RawSseEvent[] = [];
    let i = 0;

    if (!this.#bomStripped) {
      this.#bomStripped = true;
      if (text.charCodeAt(0) === 0xfeff) i = 1;
    }

    for (; i < text.length; i++) {
      const ch = text[i]!;

      if (this.#pendingCR) {
        this.#pendingCR = false;
        if (ch === "\n") continue;
      }

      if (ch === "\r") {
        this.#pendingCR = true;
        this.#processLine(this.#lineBuffer, events);
        this.#lineBuffer = "";
      } else if (ch === "\n") {
        this.#processLine(this.#lineBuffer, events);
        this.#lineBuffer = "";
      } else {
        this.#lineBuffer += ch;
      }
    }

    return events;
  }

  #processLine(line: string, events: RawSseEvent[]): void {
    if (line === "") {
      this.#dispatch(events);
      return;
    }

    if (line.charCodeAt(0) === 0x3a) return;

    const colonIdx = line.indexOf(":");
    let name: string;
    let value: string;

    if (colonIdx === -1) {
      name = line;
      value = "";
    } else {
      name = line.slice(0, colonIdx);
      value = line.slice(colonIdx + 1);
      if (value.charCodeAt(0) === 0x20) value = value.slice(1);
    }

    this.#applyField(name, value);
  }

  #applyField(name: string, value: string): void {
    switch (name) {
      case "data":
        this.#dataBuffer += value + "\n";
        return;
      case "event":
        this.#eventTypeBuffer = value;
        return;
      case "id":
        if (!HAS_NULL.test(value)) this.#lastEventId = value;
        return;
      case "retry":
        if (value.length > 0 && ASCII_DIGITS.test(value)) {
          const parsed = Number.parseInt(value, 10);
          // Number.parseInt is total: it answers for every input and reports
          // nothing, so 9007199254740993 came back as ...992 and a value above
          // u64::MAX came back as 1e20, where Rust dropped both. The shared
          //
          // sse:RawSseEventShape and restated in Rust's MAX_RETRY. Above it
          // both targets drop the field rather than one dropping and one
          // approximating (BUG-009).
          if (Number.isSafeInteger(parsed)) {
            this.#retryValue = parsed;
            this.#retryChanged = true;
          }
        }
        return;
      default:
        return;
    }
  }

  #dispatch(events: RawSseEvent[]): void {
    if (this.#dataBuffer === "") {
      this.#eventTypeBuffer = "";
      return;
    }

    const data = this.#dataBuffer.endsWith("\n")
      ? this.#dataBuffer.slice(0, -1)
      : this.#dataBuffer;

    events.push({
      event: this.#eventTypeBuffer === "" ? "message" : this.#eventTypeBuffer,
      data,
      lastEventId: this.#lastEventId,
      retry: this.#retryChanged ? this.#retryValue : null,
    });

    this.#dataBuffer = "";
    this.#eventTypeBuffer = "";
    this.#retryChanged = false;
  }
}
