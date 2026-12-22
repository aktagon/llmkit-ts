// Agent — multi-turn conversations with optional tool calling.
//
// @invariant history is mutated only inside run(), once, when the call
//   succeeds. A call is all-or-nothing (owner decision 4, HANDOFF-105 F4): on
//   any throw after the call starts — a non-2xx response, a middleware veto,
//   max iterations, a stopped stream — the history is what it was before the
//   call. The error thrown is the one that stopped the call, and unsavedView()
//   returns the complete turns the call made, tool results included (owner
//   decision 2, F5): a trailing model turn with a tool call that has no result
//   is dropped with the results it has (BUG-127).
// @invariant a tool that throws, or that nobody registered, never ends the
//   loop: it becomes a tool result with `"error: ..."` content and isError
//   set, which the model reads (ADR-088 Amendment 1). The one exception is
//   cancellation: when the call's signal has aborted by the time a tool
//   returns, the call rejects with the abort reason and records no result.
// @invariant chat and stream loop over the same private step: one provider
//   round trip plus that turn's tool runs (ADR-111 AGS-003, STEP-005). Only
//   the round trip differs.

import { PROVIDERS, type ProviderSpec } from "./providers/providers.ts";
import { ValidationError } from "./errors.ts";
import { apiErrorFromReply } from "./error_reply.ts";
import { accumulateUsage, attachRaw, decodeResponse } from "./response.ts";
import { partsToolCalls, responseToolCalls } from "./response_parts.ts";
import { wireShapeTurnRebuild } from "./providers/stream.ts";
import {
  encodeChat,
  executeRequest,
  prepareRequest,
  toolRunArgs,
  type PreparedRequest,
  type SendOptions,
} from "./request.ts";
import { firePost, firePre } from "./middleware.ts";
import type { Event, MiddlewareFn } from "./providers/middleware.ts";
import { applyCaching } from "./caching.ts";
import type {
  Provider,
  Request,
  Response as PromptResponse,
  Tool,
  Usage,
} from "./types.ts";
import type { Message, Part, ToolCall, ToolResult } from "./structs.ts";
import { chatModelListed } from "./model_lookup.ts";

const DEFAULT_MAX_TOOL_ITERATIONS = 10;

// AgentSendOptions are the Agent's send options plus its loop control
// (ADR-098 RQC-002).
export interface AgentSendOptions extends SendOptions {
  maxToolIterations?: number | bigint;
}

// A RoundTrip sends one turn's encoded request and returns the decoded turn
// with the body text it was decoded from. chat sends it in one shot; stream
// streams it and decodes the body the turn-rebuild table rebuilt (ADR-111).
export type RoundTrip = (
  provider: Provider,
  cfg: ProviderSpec,
  model: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  options: SendOptions,
) => Promise<{ decoded: PromptResponse; text: string }>;

// StepHooks report a step's progress to Agent.stream's events: each tool call
// before it runs, each result after it ran, and the turn's usage at its end.
export interface StepHooks {
  toolCall?(call: ToolCall): void | Promise<void>;
  toolResult?(result: ToolResult): void | Promise<void>;
  turnEnd?(usage: Usage): void | Promise<void>;
}

// AgentCall is the state of one chat or stream call: the prepared request,
// the history it started from, its own turns so far, and its usage total.
interface AgentCall {
  cfg: ProviderSpec;
  prepared: PreparedRequest;
  history: readonly Message[];
  turns: Message[];
  total: Usage | undefined;
}

export class Agent {
  private readonly provider: Provider;
  // The Request every turn sends, without its messages: the model, system,
  // tool definitions and options (ADR-098 RQC-001). The history fills
  // messages on each turn.
  private readonly request: Request;
  // The functions that run the tools, kept beside the Request, which holds
  // only their definitions (RQC-018).
  private readonly tools: Tool[];
  private readonly options: AgentSendOptions;
  // The public Message list (ADR-100). An assistant turn the loop received
  // carries its providerTurn (ADR-085) beside its parts, which stay what the
  // loop reads to run tools; the next request replays the providerTurn.
  private history: Message[] = [];
  // The turns of the last call, when it failed; empty after a call that
  // succeeded (HANDOFF-105 F5, owner decision 2).
  private unsaved: Message[] = [];

  constructor(
    provider: Provider,
    request: Request = {},
    tools: Tool[] = [],
    options: AgentSendOptions = {},
  ) {
    if (!PROVIDERS[provider.name]) {
      throw new ValidationError("provider", `unknown: ${provider.name}`);
    }
    if (!provider.apiKey) {
      throw new ValidationError("apiKey", "required");
    }
    this.provider = provider;
    this.request = request;
    this.tools = tools;
    this.options = options;
  }

  // historyView exposes the agent's conversation history to the typed
  // builder's `bot.messages` reader (ADR-020 HIST-004). The returned array
  // and each parts array are fresh copies so callers can iterate without
  // invalidation when the agent appends mid-loop; the part payloads are
  // shared with runtime state by the shallow-immutability rule documented
  // on `bot.messages`.
  historyView(): readonly Message[] {
    return copyMessages(this.history);
  }

  // unsavedView exposes the turns of the last failed call to the typed
  // builder's `bot.unsavedTurns` reader, copied as historyView copies.
  unsavedView(): readonly Message[] {
    return copyMessages(this.unsaved);
  }

  // seedHistory replaces the history with the public Message list passed
  // via the typed builder's `bot.history(...)` chain (ADR-020 HIST-007). A
  // turn restored from loadHistory carries its providerTurn back into the
  // loop, which is what makes cross-process resume (ADR-023) replay rather
  // than reconstruct.
  seedHistory(messages: readonly Message[]): void {
    this.history.length = 0;
    this.history.push(...copyMessages(messages));
  }

  // chatWireShape is the wire shape every turn of this agent is sent under.
  chatWireShape(): string {
    return PROVIDERS[this.provider.name]!.chatWireShape;
  }

  // `options` carries the call's abort signal (STEP-002, BUG-064).
  async chat(message: string, options: SendOptions = {}): Promise<PromptResponse> {
    return this.run(message, sendOneShot, {}, { ...this.options, ...options });
  }

  // stream is chat with each turn's request streamed (ADR-111 AGS-001).
  // `options` carries the call's abort signal (STEP-002).
  async stream(
    message: string,
    roundTrip: RoundTrip,
    hooks: StepHooks,
    options: SendOptions,
  ): Promise<PromptResponse> {
    // Every call clears the unsaved turns of the call before, a call
    // rejected here included (BUG-127).
    this.unsaved = [];
    // A streamed turn is replayed from the body its wire shape's turn-rebuild
    // table rebuilds; a shape without a table has no turn to replay
    // (ADR-111 AGS-001).
    const shape = this.chatWireShape();
    if (!wireShapeTurnRebuild(shape)) {
      throw new ValidationError(
        "chatWireShape",
        `Agent.stream is not supported on wire shape ${shape}: it declares no stream turn-rebuild table`,
      );
    }
    return this.run(message, roundTrip, hooks, { ...this.options, ...options });
  }

  // run is the call chat and stream both make: it loops over step until a
  // turn calls no tool, or the iteration cap is reached (STEP-005).
  //
  // The request is prepared (validated, model resolved) with the user turn
  // before the turn joins the history, so a rejected request leaves the
  // history as it was (HANDOFF-105 F3). Every turn of the loop sends the same
  // Request with a longer history, so one preparation holds for all of them.
  // Once the call starts it is all-or-nothing (owner decision 4, F4). The call
  // builds its turns in a list of its own and adds them to the history only
  // when it succeeds (HANDOFF-105 F5), so bot.messages never shows a running
  // call's turns. A finished call replaces the history with the history it
  // started from plus its own turns, as in Go and Rust (HANDOFF-105 F7, owner
  // decision 3): of two overlapping calls, the one that finishes last wins.
  private async run(
    message: string,
    roundTrip: RoundTrip,
    hooks: StepHooks,
    options: AgentSendOptions,
  ): Promise<PromptResponse> {
    this.unsaved = [];
    const cfg = PROVIDERS[this.provider.name]!;
    const history = [...this.history];
    const prepared = prepareRequest(this.provider, cfg, {
      ...this.request,
      messages: [...history, { role: "user", parts: textParts(message) }],
    });
    // The call's turns start with the user turn prepareRequest returned, as
    // in Go and Rust: the saved turn is the one the call sends (HANDOFF-105 F6).
    const call: AgentCall = {
      cfg,
      prepared,
      history,
      turns: (prepared.messages ?? []).slice(history.length),
      total: undefined,
    };
    const maxIters = options.maxToolIterations ?? DEFAULT_MAX_TOOL_ITERATIONS;
    let final: { response: PromptResponse; usage: Usage } | undefined;
    try {
      for (let i = 0; i < maxIters && !final; i++) {
        final = await this.step(call, roundTrip, hooks, options);
      }
      if (!final) throw new Error(`max tool iterations (${maxIters}) reached`);
    } catch (err) {
      this.unsaved = completeTurns(call.turns);
      throw err;
    }
    // The call has succeeded: it saves its history before the last turn_end,
    // so a caller that stops at that event keeps the call (BUG-127 rule 3).
    this.history = [...history, ...call.turns];
    try {
      await hooks.turnEnd?.(final.usage);
    } catch {
      // A stop at the last event stops nothing: the call is complete.
    }
    return final.response;
  }

  // step is one provider round trip plus the tool runs that turn needs
  // (ADR-111 STEP-001). It sends the history and the call's turns so far,
  // appends each new turn to call.turns, and adds the turn's usage to
  // call.total. It returns the final Response and the turn's usage when the
  // turn called no tool, and undefined when the loop goes on; run reports the
  // last turn_end once the history is saved. Errors are thrown to the caller
  // (STEP-003); the options, abort signal included, come per call (STEP-002).
  private async step(
    call: AgentCall,
    roundTrip: RoundTrip,
    hooks: StepHooks,
    options: AgentSendOptions,
  ): Promise<{ response: PromptResponse; usage: Usage } | undefined> {
    const { cfg, prepared, history, turns } = call;
    const mw = options.middleware;
    // The shared encoder (ADR-026 PIPE-001, ADR-098 RQC-001, RQC-017): the
    // history becomes the Request's messages, and encodeChat checks every
    // turn before the pre hook fires, as on the Text/batch path.
    const { request, body, headers } = encodeChat(this.provider, cfg, {
      ...prepared,
      messages: [...history, ...turns],
    });
    const model = request.model;
    const llmEvent: Event = {
      op: "llm_request",
      phase: "pre",
      provider: this.provider.name,
      model,
      modelUnlisted: !chatModelListed(this.provider.name, model),
    };
    const veto = firePre(mw, llmEvent);
    if (veto) throw veto;
    const llmStart = performance.now();

    let respText: string;
    let decoded: PromptResponse;
    try {
      // Caching is a shared request-construction step (ADR-026): applied on
      // every send path by construction, like Text/batch. Before this, a
      // .caching() agent silently paid full input price every turn (BUG-004).
      if (options.caching) {
        await applyCaching(body, this.provider, cfg, model, options);
      }
      // ADR-076 SYM-004: the tool loop reads through the public codec, so a
      // turn sees the same projection Text.prompt does.
      ({ decoded, text: respText } = await roundTrip(this.provider, cfg, model, body, headers, options));
      // Seeded from the first turn, not from zeros: absorbing addition's
      // identity is a REPORTED zero, and an all-unreported seed would absorb
      // every turn to nothing (ADR-081 AVAIL-005).
      call.total =
        call.total === undefined ? decoded.usage : accumulateUsage(call.total, decoded.usage);
    } catch (err) {
      firePost(mw, {
        ...llmEvent,
        err: err instanceof Error ? err : new Error(String(err)),
        duration: performance.now() - llmStart,
      });
      throw err;
    }
    firePost(mw, {
      ...llmEvent,
      usage: decoded.usage,
      duration: performance.now() - llmStart,
    });

    // Record the assistant turn as the response's parts: its text and its
    // tool calls, in the order the provider sent them (owner decision 1,
    // HANDOFF-105 F4). providerTurn is the same turn as the provider wrote
    // it, and is what the NEXT request sends (ADR-085). Before F4 the loop
    // kept only the tool calls of a tool turn, which dropped the model's
    // text beside them.
    const assistantTurn: Message = { role: "assistant", parts: [...decoded.parts] };
    if (decoded.providerTurn) assistantTurn.providerTurn = decoded.providerTurn;
    turns.push(assistantTurn);
    const calls = responseToolCalls(decoded);
    for (const toolCall of calls) {
      await hooks.toolCall?.(toolCall);
      // One ToolResult per call: the history turn and the streamed event
      // carry the same value, error flag included (ADR-088 STEP-020).
      const result = await this.runTool(toolCall, model, mw, options.signal);
      // One tool turn per result (ADR-100 MSG-009).
      turns.push({ role: "tool", parts: [{ toolResult: result }] });
      await hooks.toolResult?.(result);
    }
    if (calls.length > 0) {
      await hooks.turnEnd?.(decoded.usage);
      return undefined;
    }
    // The terminal Response is the decoder's, with the loop's usage total
    // (ADR-076 SYM-004: one reader).
    const result: PromptResponse = { ...decoded, usage: call.total ?? {} };
    return { response: attachRaw(result, respText, !!options.raw), usage: decoded.usage };
  }

  // runTool runs one tool call between its tool_call middleware events and
  // returns its result (ADR-088 Amendment 1). It is the one place the loop
  // builds a ToolResult (STEP-020).
  //
  // A tool that throws any value and a tool nobody registered both give an
  // error result the model reads: the text starts with "error: " and isError
  // is set. Both fire the pre and the post event, and the post event carries
  // the error (STEP-018).
  //
  // runTool throws, and returns no result, in two cases: a middleware veto,
  // and a signal that has aborted by the time the tool returns. A tool
  // receives no signal, so the loop checks after the tool ran; cancellation is
  // never sent to the model as a result (STEP-017).
  private async runTool(
    call: ToolCall,
    model: string,
    mw: MiddlewareFn[] | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> {
    const callArgs = toolRunArgs(call);
    const toolEvent: Event = {
      op: "tool_call",
      phase: "pre",
      provider: this.provider.name,
      model,
      tool: call.name,
      args: callArgs,
    };
    const toolVeto = firePre(mw, toolEvent);
    if (toolVeto) throw toolVeto;
    const toolStart = performance.now();

    let content = "";
    let runErr: Error | undefined;
    const tool = this.tools.find((t) => t.name === call.name);
    if (!tool) {
      // The name is written as the model sent it, the same bytes in every SDK.
      runErr = new Error(`unknown tool "${call.name}"`);
    } else {
      try {
        content = await tool.run(callArgs);
      } catch (err) {
        runErr = toError(err);
      }
      if (signal?.aborted) {
        firePost(mw, {
          ...toolEvent,
          err: toError(signal.reason),
          duration: performance.now() - toolStart,
        });
        throw signal.reason;
      }
    }
    if (runErr) content = `error: ${runErr.message}`;
    firePost(mw, {
      ...toolEvent,
      result: content,
      err: runErr,
      duration: performance.now() - toolStart,
    });
    // isError is set only on a failed result, so a successful one is the
    // object it was before the flag existed.
    return runErr ? { toolUseId: call.id, content, isError: true } : { toolUseId: call.id, content };
  }
}

// sendOneShot is chat's round trip: one POST, the whole body decoded.
async function sendOneShot(
  provider: Provider,
  cfg: ProviderSpec,
  model: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  options: SendOptions,
): Promise<{ decoded: PromptResponse; text: string }> {
  const resp = await executeRequest(provider, cfg, model, body, options, headers);
  if (!resp.ok) {
    throw apiErrorFromReply(cfg, resp.status, resp.headers, resp.text);
  }
  return { decoded: decodeResponse(provider.name, cfg.chatWireShape, resp.text), text: resp.text };
}

// toError is a thrown value as an Error: the value itself when it is one.
function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

// textParts is one text part, or none for empty text: a turn with no parts
// sends "" as before ADR-100, and matches the other SDKs' agent history.
function textParts(text: string): Part[] {
  return text ? [{ text }] : [];
}

// completeTurns is a failed call's turns without a trailing model turn that
// is not complete: one with a tool call that has no result yet. That turn
// goes with the results it already has, so the unsaved turns are always valid
// to send (BUG-127, owner decision 2026-11-28). The tools that ran are not
// undone.
function completeTurns(turns: Message[]): Message[] {
  const last = turns.findLastIndex((m) => m.role === "assistant");
  if (last < 0) return turns;
  const calls = partsToolCalls(turns[last]!.parts).length;
  const results = turns.length - 1 - last;
  return results < calls ? turns.slice(0, last) : turns;
}

// copyMessages copies the outer array and each parts array.
export function copyMessages(messages: readonly Message[]): Message[] {
  return messages.map((m) => ({ ...m, parts: [...m.parts] }));
}
