// D2.6 (plan-018) — owns Agent.prompt + Agent.reset translation. The
// legacy `Agent` class (formerly exported from llmkit.ts) is now
// reachable only as an internal helper imported from agent.ts under
// the alias `LegacyAgent`; the typed-builder is the only public entry
// point for tool-calling sessions.
//
// Stateful builder pattern: *Agent (typed-builder) has a private
// `_state?: AgentState` field that wraps a live LegacyAgent instance.
// First call to .prompt() lazily constructs it from the chained
// config; subsequent calls reuse it so history accumulates.
//
//
// (TS_BUILDER_POST_MUTATION["Agent"] = "out._state = undefined"):
// every chain method clones the receiver and zeroes the clone's
// state. So a forked clone via `.system("new")` starts with fresh
// state, even though the parent's state is preserved. This is the
// load-bearing contract — without the post-mutation hook, forks
// would silently share their parent's accumulated history.

import { Agent as LegacyAgent, type AgentSendOptions, type RoundTrip } from "../agent.ts";
import { checkCacheTTL } from "../caching.ts";
import type { ProviderName } from "../providers/providers.ts";
import type { Message, ToolCall, ToolDefinition, ToolResult } from "../structs.ts";
import type { CallOptions } from "../call_options.ts";
import type { Provider, Request, Response, Tool, Usage } from "../types.ts";
import { openStream, readStream, streamResponse, streamSpec } from "../stream_reader.ts";
import type { Agent } from "./builders.ts";
import { bridge } from "./stream.ts";

export class AgentState {
  agent: LegacyAgent;
  constructor(agent: LegacyAgent) {
    this.agent = agent;
  }
}

// toolDefinitions keeps what the request sends of each tool: its name,
// description and schema (ADR-098 RQC-018).
function toolDefinitions(tools: Tool[]): ToolDefinition[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    schema: t.schema,
  }));
}

// initAgent constructs the underlying agent from the chained config: the
// Request each turn sends, the tools, and the send options. The builder's
// model goes into Request.model, so the provider carries none. A TTL that is
// not positive whole seconds throws (checkCacheTTL) and leaves no state.
function initAgent(b: Agent): AgentState {
  checkCacheTTL(b._cacheTTL);
  const provider: Provider = {
    name: b.client.provider.name as ProviderName,
    apiKey: b.client.provider.apiKey,
    headers: b.client.provider.headers,
    timeoutMs: b.client.provider.timeoutMs,
    fetch: b.client.provider.fetch,
  };
  if (b.client.provider.baseUrl) provider.baseUrl = b.client.provider.baseUrl;

  const request: Request = {};
  if (b._model) request.model = b._model;
  if (b._system) request.system = b._system;
  if (b._tools.length > 0) request.tools = toolDefinitions(b._tools);
  if (b._maxTokens !== undefined) request.maxTokens = b._maxTokens;
  if (b._temperature !== undefined) request.temperature = b._temperature;
  if (b._topP !== undefined) request.topP = b._topP;
  if (b._topK !== undefined) request.topK = b._topK;
  if (b._frequencyPenalty !== undefined)
    request.frequencyPenalty = b._frequencyPenalty;
  if (b._presencePenalty !== undefined)
    request.presencePenalty = b._presencePenalty;
  if (b._seed !== undefined) request.seed = b._seed;
  if (b._stopSequences.length > 0) request.stop = b._stopSequences;
  if (b._thinkingBudget !== undefined)
    request.thinkingBudget = b._thinkingBudget;
  if (b._reasoningEffort !== undefined)
    request.reasoningEffort = b._reasoningEffort;
  if (b._thinkingType !== undefined) request.thinkingType = b._thinkingType;
  if (b._safetySettings.length > 0) request.safetySettings = b._safetySettings;

  const options: AgentSendOptions = {};
  if (b._maxToolIterations !== undefined)
    options.maxToolIterations = b._maxToolIterations;
  if (b._caching) options.caching = true;
  if (b._cacheTTL !== undefined) options.cacheTTL = b._cacheTTL;
  if (b._middleware.length > 0) options.middleware = b._middleware;
  if (b._raw) options.raw = true;

  const agent = new LegacyAgent(provider, request, [...b._tools], options);
  // ADR-020 HIST-007: seed the legacy agent's history from the chain's
  // typed Message list. Copies are shallow (the part payloads are shared
  // with the chain — per shallow-immutability the chain is already a
  // clone-of-clone-stem, so no aliasing concern).
  if (b._history.length > 0) {
    agent.seedHistory(b._history);
  }
  return new AgentState(agent);
}

export async function agentPrompt(
  b: Agent,
  msg: string,
  call?: CallOptions,
): Promise<Response> {
  if (!b._state) {
    b._state = initAgent(b);
  }
  return await b._state.agent.chat(msg, { signal: call?.signal });
}

// Clears state. Chain config (system, tools, max-tokens, ...) is
// preserved — Reset on the typed builder does NOT throw away the
// configured tools, even though the underlying LegacyAgent.reset()
// clears tools too. Since we just nullify the wrapper, the next
// .prompt() re-runs initAgent and re-adds tools from the typed
// builder's own _tools slice.
export function agentReset(b: Agent): void {
  b._state = undefined;
}

// ADR-020 HIST-004: bot.messages returns the agent's history. Returns an
// empty readonly array before the first .prompt() call. The outer array and
// each Message.parts are fresh copies (no aliasing); the part payloads are
// shared with the agent's runtime state by ADR-020's shallow-immutability
// rule — treat the returned messages as read-only. A turn the agent
// received carries its providerTurn (ADR-085), so save() keeps it.
export function agentMessages(b: Agent): readonly Message[] {
  if (!b._state) return [];
  return b._state.agent.historyView();
}

// HANDOFF-105 F5, owner decision 2: bot.unsavedTurns returns the turns of the
// last .prompt() or .stream() call when it failed or was stopped, in order:
// the user turn, then each complete assistant turn and its tool results. A
// model turn whose tool calls do not all have a result yet is left out with
// the results it has, so the turns are always valid to send (BUG-127). A tool
// that ran is not undone: a retry runs it again. A failed call leaves the
// history as it was, so these turns are in no history. Empty after a call that
// succeeded, after a call rejected before it started, and before the first
// call. Copied as bot.messages is.
export function agentUnsavedTurns(b: Agent): readonly Message[] {
  if (!b._state) return [];
  return b._state.agent.unsavedView();
}

/**
 * One event of an agent stream, told apart by `type`:
 *
 * - `"text_delta"`: a piece of the model's text, as it arrives.
 * - `"tool_call"`: a tool call, once the turn that made it is complete and
 *   before the tool runs.
 * - `"tool_result"`: the result of a tool call, after the tool ran.
 * - `"turn_end"`: the end of one model turn and its tool runs, with that
 *   turn's usage.
 */
export type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "tool_result"; result: ToolResult }
  | { type: "turn_end"; usage: Usage };

/**
 * Trailing-handle agent stream. Iterate via `for await ... of` to consume the
 * events of every turn; after iteration completes, `response()` returns the
 * final Response, the one `prompt` would return (usage summed over the
 * turns), and `error()` returns any terminal error.
 *
 * Events are handed over one at a time: the agent goes on only when the loop
 * asks for the next event. A tool runs only after the loop has taken its
 * `tool_call` event, so a `break` at that event means the tool never runs.
 *
 * The call's turns join the history just before the last `turn_end`, so a
 * `break` at that event keeps the call. An error, or a `break` before it,
 * leaves the history unchanged and keeps the complete turns in
 * `unsavedTurns`, as a failed `prompt` does: a model turn whose tool calls do
 * not all have a result is left out with the results it has. Tools that ran
 * are not undone, so a retry runs them again.
 *
 * @example
 *   const s = bot.stream("Weather in Paris?");
 *   for await (const ev of s) {
 *     if (ev.type === "text_delta") process.stdout.write(ev.text);
 *     else if (ev.type === "tool_call") console.log("call", ev.call.name);
 *   }
 *   const resp = s.response();
 */
export class AgentStream implements AsyncIterable<AgentEvent> {
  #builder: Agent;
  #msg: string;
  // The abort signal of the stream call that made this object (BUG-064).
  #signal: AbortSignal | undefined;
  #resp: Response | null = null;
  #err: Error | null = null;

  /** @internal */
  constructor(b: Agent, msg: string, call?: CallOptions) {
    this.#builder = b;
    this.#msg = msg;
    this.#signal = call?.signal;
  }

  /** The final response once iteration ends; null when the stream failed. */
  response(): Response | null {
    return this.#resp;
  }

  /** Terminal error, if any. */
  error(): Error | null {
    return this.#err;
  }

  [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
    return bridge<AgentEvent, Response>(
      (push, signal) => this.#run(push, signal),
      (resp, err) => {
        if (this.#resp === null) this.#resp = resp;
        if (this.#err === null) this.#err = err;
      },
      // One event at a time: a tool runs only after the caller has taken its
      // tool_call event (BUG-127).
      true,
      this.#signal,
    );
  }

  async #run(push: (ev: AgentEvent) => Promise<void>, signal: AbortSignal): Promise<Response> {
    const b = this.#builder;
    if (!b._state) b._state = initAgent(b);
    const agent = b._state.agent;
    const roundTrip: RoundTrip = async (provider, cfg, model, body, headers, options) => {
      const spec = streamSpec(provider.name, cfg);
      const stream = await openStream(provider, cfg, spec, model, body, headers, options);
      const outcome = await readStream(
        stream,
        spec,
        (text) => push({ type: "text_delta", text }),
        options.signal,
      );
      return { decoded: streamResponse(provider.name, spec, outcome, ""), text: outcome.rebuilt ?? "" };
    };
    return agent.stream(
      this.#msg,
      roundTrip,
      {
        toolCall: (call) => push({ type: "tool_call", call }),
        toolResult: (result) => push({ type: "tool_result", result }),
        turnEnd: (usage) => push({ type: "turn_end", usage }),
      },
      { signal },
    );
  }
}

export function agentStream(b: Agent, msg: string, call?: CallOptions): AgentStream {
  return new AgentStream(b, msg, call);
}
