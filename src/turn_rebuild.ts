// Stream turn-rebuild assembler (ADR-111 TRB-003, TRB-006).
//
// A wire shape's turn-rebuild table says how the fragments of a streamed turn
// form the body a one-shot call returns. This module applies the rows to each
// JSON data frame and keeps the result as raw JSON text: it splices the
// provider's bytes and never re-encodes a value, because JSON.parse followed by
// JSON.stringify changes bytes (an integer past 2^53, for one), and ADR-085
// replays the provider's bytes unchanged.
//
//
//   - rows apply to each frame in row order, so the body's keys appear in the
//     order they were first written;
//   - a missing value or JSON null writes nothing;
//   - set-once accepts an identical repeat and refuses a different value
//     (StreamError "malformed");
//   - append-string splices the inner text of a JSON string, escapes kept; ""
//     writes nothing; a non-string is "malformed";
//   - final-body keeps the last non-null value;
//   - a slot opens the first time a row meets an element with that key, in
//     frame order; an element with no key uses the keyless slot "null";
//   - at the end, a row's default is written if its target was never set;
//   - the bytes written to the body are counted, and past 16 MiB the stream
//     is "too_large".

import { StreamError } from "./errors.ts";
import { extractRawJsonPath, rawJsonElements } from "./provider_turn.ts";
import type { TurnRebuildMode, TurnRebuildRow } from "./providers/stream.ts";

/** The cap on the bytes written to one rebuilt turn (TRB-006). */
export const TURN_LIMIT = 16 * 1024 * 1024;

// A body node: an object (insertion-ordered), a raw JSON value, a string
// built from appended pieces, a one-element list ([0] targets), or a slot
// array keyed by slot key ([] targets).
type Obj = Map<string, BodyNode>;
type BodyNode =
  | Obj
  | { kind: "raw"; text: string }
  | { kind: "str"; parts: string[] }
  | { kind: "list"; items: Obj[] }
  | { kind: "slots"; slots: Map<string, Obj> };

/** TurnRebuilder rebuilds one turn's one-shot body from its stream frames. */
export class TurnRebuilder {
  readonly #rows: readonly TurnRebuildRow[];
  readonly #root: Obj = new Map();
  #written = 0;

  constructor(rows: readonly TurnRebuildRow[]) {
    this.#rows = rows;
  }

  /** feed applies every row to one JSON data frame of SSE event `event`. */
  feed(event: string, data: string): void {
    for (const row of this.#rows) {
      if (row.frame && row.frame !== event) continue;
      if (!row.slotKey) {
        const raw = present(resolve(data, row.source));
        if (raw !== undefined) this.#apply(row.mode, row.target, raw, undefined);
        continue;
      }
      const [arrayPath, keyField] = splitSlot(row.slotKey);
      const [, sourceField] = splitSlot(row.source);
      const array = resolve(data, arrayPath)?.trim();
      if (array === undefined || !array.startsWith("[")) continue;
      for (const element of rawJsonElements(array) ?? []) {
        const key = resolve(element, keyField)?.trim() ?? "null";
        this.#openSlot(row.target, key);
        const raw = present(resolve(element, sourceField));
        if (raw !== undefined) this.#apply(row.mode, row.target, raw, key);
      }
    }
  }

  /** finish writes the defaults of targets no frame set and returns the body. */
  finish(): string {
    for (const row of this.#rows) {
      if (row.default && !row.slotKey && !this.#has(row.target)) {
        this.#apply("set-once", row.target, row.default, undefined);
      }
    }
    return serialize(this.#root);
  }

  #count(n: number): void {
    this.#written += n;
    if (this.#written > TURN_LIMIT) {
      throw new StreamError("too_large", `rebuilt turn exceeds ${TURN_LIMIT} bytes`);
    }
  }

  #apply(mode: TurnRebuildMode, target: string, raw: string, slot: string | undefined): void {
    const [parent, key] = this.#parent(target, slot, true)!;
    const old = parent.get(key);
    switch (mode) {
      case "set-once":
        if (old !== undefined) {
          if (!(isLeaf(old) && old.kind === "raw" && old.text === raw)) {
            throw new StreamError("malformed", `${target}: a second, different value ${clip(raw)}`);
          }
          return;
        }
        this.#count(utf8Length(raw));
        parent.set(key, { kind: "raw", text: raw });
        return;
      case "append-string": {
        if (!raw.startsWith('"')) {
          throw new StreamError("malformed", `${target}: append of a non-string ${clip(raw)}`);
        }
        const inner = raw.slice(1, -1);
        if (inner === "") return;
        if (old !== undefined && !(isLeaf(old) && old.kind === "str")) {
          throw new StreamError("malformed", `${target}: append to a value that is not a string`);
        }
        this.#count(utf8Length(inner));
        if (old === undefined) parent.set(key, { kind: "str", parts: [inner] });
        else old.parts.push(inner);
        return;
      }
      case "final-body":
        if (old !== undefined && isLeaf(old) && old.kind === "raw") {
          this.#written -= utf8Length(old.text);
        }
        this.#count(utf8Length(raw));
        parent.set(key, { kind: "raw", text: raw });
        return;
    }
  }

  #has(target: string): boolean {
    const found = this.#parent(target, undefined, false);
    return found !== undefined && found[0].has(found[1]);
  }

  // #parent returns the object holding the last segment of `path`, and that
  // segment, creating the objects on the way when `create` is set.
  #parent(path: string, slot: string | undefined, create: boolean): [Obj, string] | undefined {
    const segs = path.split(".");
    let node = this.#root;
    for (const seg of segs.slice(0, -1)) {
      const [name, index] = segment(seg);
      let child = node.get(name);
      if (index === undefined) {
        if (child === undefined) {
          if (!create) return undefined;
          child = new Map();
          node.set(name, child);
        }
        node = child as Obj;
      } else if (index === -1) {
        if (child === undefined) {
          child = { kind: "slots", slots: new Map() };
          node.set(name, child);
        }
        const slots = (child as { slots: Map<string, Obj> }).slots;
        const key = slot ?? "null";
        let entry = slots.get(key);
        if (entry === undefined) {
          if (!create) return undefined;
          entry = new Map();
          slots.set(key, entry);
        }
        node = entry;
      } else {
        if (index !== 0) throw new Error(`turn rebuild: only [0] and [] targets are supported: ${path}`);
        if (child === undefined) {
          if (!create) return undefined;
          child = { kind: "list", items: [new Map()] };
          node.set(name, child);
        }
        node = (child as { items: Obj[] }).items[0]!;
      }
    }
    return [node, segs[segs.length - 1]!];
  }

  // #openSlot opens the slot keyed `slot` in the slot array `target` names.
  #openSlot(target: string, slot: string): void {
    const [head] = splitSlot(target);
    const segs = head.split(".");
    let node = this.#root;
    for (const seg of segs.slice(0, -1)) {
      const [name, index] = segment(seg);
      let child = node.get(name);
      if (index === 0) {
        if (child === undefined) {
          child = { kind: "list", items: [new Map()] };
          node.set(name, child);
        }
        node = (child as { items: Obj[] }).items[0]!;
      } else {
        if (child === undefined) {
          child = new Map();
          node.set(name, child);
        }
        node = child as Obj;
      }
    }
    const last = segs[segs.length - 1]!;
    let array = node.get(last);
    if (array === undefined) {
      array = { kind: "slots", slots: new Map() };
      node.set(last, array);
    }
    const slots = (array as { slots: Map<string, Obj> }).slots;
    if (!slots.has(slot)) slots.set(slot, new Map());
  }
}

function isLeaf(node: BodyNode): node is Exclude<BodyNode, Obj> {
  return !(node instanceof Map);
}

function serialize(node: BodyNode): string {
  if (node instanceof Map) {
    const members: string[] = [];
    for (const [k, v] of node) members.push(`${JSON.stringify(k)}:${serialize(v)}`);
    return `{${members.join(",")}}`;
  }
  switch (node.kind) {
    case "raw":
      return node.text;
    case "str":
      return `"${node.parts.join("")}"`;
    case "list":
      return `[${node.items.map(serialize).join(",")}]`;
    case "slots":
      return `[${[...node.slots.values()].map(serialize).join(",")}]`;
  }
}

// resolve returns the raw JSON text at a dot path of [N]-indexed segments, or
// undefined when the path does not resolve.
function resolve(text: string, path: string): string | undefined {
  return extractRawJsonPath(text, path);
}

// present is the trimmed raw value, or undefined for a missing value or null.
function present(raw: string | undefined): string | undefined {
  const t = raw?.trim();
  return t === undefined || t === "null" ? undefined : t;
}

// segment splits "a" -> [a, undefined], "a[0]" -> [a, 0], "a[]" -> [a, -1].
function segment(seg: string): [string, number | undefined] {
  if (seg.endsWith("[]")) return [seg.slice(0, -2), -1];
  const bracket = seg.indexOf("[");
  if (seg.endsWith("]") && bracket !== -1) {
    return [seg.slice(0, bracket), Number(seg.slice(bracket + 1, -1))];
  }
  return [seg, undefined];
}

// splitSlot splits "a[].b" into ["a", "b"].
function splitSlot(path: string): [string, string] {
  const at = path.indexOf("[].");
  return at === -1 ? [path, ""] : [path.slice(0, at), path.slice(at + 3)];
}

function clip(raw: string): string {
  return raw.length > 40 ? `${raw.slice(0, 40)}...` : raw;
}

// utf8Length is the UTF-8 byte length of a string, without encoding it.
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}
