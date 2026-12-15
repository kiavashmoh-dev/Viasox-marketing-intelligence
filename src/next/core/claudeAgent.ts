/**
 * Streaming tool-use loop against the Claude Messages API.
 *
 * A general client: it knows nothing about the app's modules or about any
 * particular tool. The caller supplies the system blocks, the tool
 * definitions and an executeTool function; this file runs the loop
 * (stream a reply, run the tools it asks for, send all results back in one
 * user message, repeat) and reports progress through callbacks.
 *
 * Why a separate file from claude.ts: that file returns strings from
 * buffered, single-turn calls through a proxy that cannot stream. A tool
 * loop needs whole content-block arrays (thinking blocks with signatures,
 * tool_use, tool_result) sent back byte for byte, so it gets its own types
 * and goes direct to the API.
 *
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 */

import { RESEARCH_AGENT_MODEL, RESEARCH_AGENT_FALLBACK_MODEL } from './models';

// ─── Public types ───────────────────────────────────────────────────────────

export interface AgentTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolOutcome {
  content: string;
  isError?: boolean;
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Where a call stands among the calls of the same tool in one reply
 *  (3 of 12), counted from 1. */
export interface ToolPosition {
  index: number;
  total: number;
}

export interface AgentCallbacks {
  onTextDelta?: (delta: string) => void;
  /** Once per finished text block. */
  onAssistantText?: (fullText: string) => void;
  /** The reply has started to write a call to this tool. A reply can hold
   *  many calls and take minutes; none of them runs before it is complete. */
  onToolWriting?: (name: string) => void;
  /** The reply has finished writing this call and is still going on. The
   *  call itself runs later (onToolStart), unless the reply breaks off. */
  onToolWritten?: (call: ToolCall) => void;
  onToolStart?: (call: ToolCall, position: ToolPosition) => void;
  onToolEnd?: (call: ToolCall, outcome: ToolOutcome, ms: number) => void;
  onModel?: (model: string) => void;
  /** Once per API response, with that response's token counts. */
  onUsage?: (usage: AgentUsage) => void;
  /** A request failed in a way worth retrying and will be sent again after
   *  delayMs. Text streamed by the failed attempt will be streamed again, so
   *  a screen showing live text should clear what it got from this request. */
  onRetry?: (reason: string, delayMs: number) => void;
}

/** One API content block, kept exactly as the API sent it. */
type Block = { type: string } & Record<string, unknown>;

interface ApiMessage {
  role: 'user' | 'assistant';
  content: Block[];
}

/** Opaque to callers: pass it back to runAgentTurn. */
export interface AgentConversation {
  /** The model requests go to. Fixed after the first successful request. */
  model: string;
  modelResolved: boolean;
  readonly system: Block[];
  readonly tools: Block[];
  readonly messages: ApiMessage[];
}

// ─── Constants ──────────────────────────────────────────────────────────────

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
/** DEV only: points the loop at scripts/dev/fake-anthropic.mjs. */
const BASE_URL_OVERRIDE_KEY = 'viasox_claude_base_url';

/** Room for adaptive thinking plus a long reply with several tool calls.
 *  Both models allow 128K output; 64K is the size the docs suggest for
 *  agentic turns and keeps one runaway reply from costing too much. */
const MAX_TOKENS = 64_000;
/** Set explicitly: Opus 5.5 defaults to medium, Fable 5.2 is tuned from high. */
const EFFORT = 'high';

/** Waiting for the response headers (the request is queued or the prompt is
 *  being read). */
const FIRST_BYTE_TIMEOUT_MS = 180_000;
/** Longest silence allowed between stream chunks. The API sends pings while
 *  it thinks, so a long gap means the stream is dead. */
const IDLE_TIMEOUT_MS = 180_000;

const MAX_RETRIES = 6;
const DEFAULT_MAX_TOOL_ROUNDS = 40;

const CANCELLED = 'Request was cancelled.';

function apiUrl(): string {
  let base = DEFAULT_BASE_URL;
  if (import.meta.env.DEV) {
    try {
      const override = localStorage.getItem(BASE_URL_OVERRIDE_KEY);
      if (override) base = override;
    } catch {
      // localStorage blocked: use the real API.
    }
  }
  return `${base.replace(/\/+$/, '')}/v1/messages`;
}

// ─── Errors ─────────────────────────────────────────────────────────────────

class AgentRequestError extends Error {
  status: number;
  errorType: string;
  retryable: boolean;
  retryAfterMs: number | null;
  constructor(message: string, status: number, errorType: string, retryable: boolean, retryAfterMs: number | null = null) {
    super(message);
    this.status = status;
    this.errorType = errorType;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

class AbortedError extends Error {
  timedOut: boolean;
  constructor(timedOut: boolean, phase: 'first' | 'idle') {
    super(
      timedOut
        ? phase === 'first'
          ? `API request timed out after ${Math.round(FIRST_BYTE_TIMEOUT_MS / 60000)} minutes waiting for a reply. The API may be slow. Please try again.`
          : `API request timed out: the reply stopped streaming for ${Math.round(IDLE_TIMEOUT_MS / 60000)} minutes. Please try again.`
        : CANCELLED,
    );
    this.timedOut = timedOut;
  }
}

/** A model-access failure on the first request: the key cannot use this
 *  model. Keyed on the error type and on the message naming the model, so
 *  an unrelated 404 (a wrong URL, a proxy page) is not mistaken for it. */
function isModelAccessFailure(err: AgentRequestError, model: string): boolean {
  const msg = err.message.toLowerCase();
  const namesModel = msg.includes(model.toLowerCase());
  if (err.status === 404 && err.errorType === 'not_found_error') {
    return namesModel || /\bmodel\b/.test(msg);
  }
  if (err.status === 400 || err.status === 403) {
    // The first-choice model also refuses organizations whose data-retention
    // setup it does not accept (a 400 that may not name the model).
    return namesModel || /data retention|retention (requirement|policy|configuration)/.test(msg);
  }
  return false;
}

function friendlyHttpError(status: number, errorType: string, message: string): string {
  if (status === 401) return 'Invalid API key. Please check your Anthropic API key.';
  if (status === 429) return `Rate limited after ${MAX_RETRIES} retries. The API is congested. Please wait a few minutes and try again.`;
  if (status === 529 || errorType === 'overloaded_error') {
    return `API overloaded after ${MAX_RETRIES} retries. Anthropic servers are at capacity. Please wait a few minutes and try again.`;
  }
  if (status === 400 && /prompt is too long|too many tokens|context/i.test(message)) {
    return 'This conversation is now too long for the agent. Confirm or discard this review, then start a new research.';
  }
  return `API error (${status}${errorType ? ` ${errorType}` : ''}): ${message}`;
}

function parseErrorBody(text: string): { type: string; message: string } {
  try {
    const data = JSON.parse(text) as { error?: { type?: unknown; message?: unknown } };
    const type = typeof data.error?.type === 'string' ? data.error.type : '';
    const message = typeof data.error?.message === 'string' ? data.error.message : text;
    return { type, message };
  } catch {
    return { type: '', message: text.slice(0, 500) };
  }
}

const RETRYABLE_STREAM_ERRORS = new Set(['overloaded_error', 'api_error', 'rate_limit_error']);

// ─── Conversation ───────────────────────────────────────────────────────────

export function createConversation(opts: { system: string[]; tools: AgentTool[] }): AgentConversation {
  // Breakpoints live on the last system block and the last tool. Both are
  // fixed here, so every request of the conversation sends the same bytes
  // and the prefix stays cached.
  const system: Block[] = opts.system.map((text, i) => {
    const block: Block = { type: 'text', text };
    if (i === opts.system.length - 1) block.cache_control = { type: 'ephemeral' };
    return block;
  });
  const tools: Block[] = opts.tools.map((t, i) => {
    const block: Record<string, unknown> = { name: t.name, description: t.description, input_schema: t.input_schema };
    if (i === opts.tools.length - 1) block.cache_control = { type: 'ephemeral' };
    return block as Block;
  });
  return {
    model: RESEARCH_AGENT_MODEL,
    modelResolved: false,
    system,
    tools,
    messages: [],
  };
}

/** The request body. Messages are copied so the moving cache breakpoint on
 *  the newest user message never lands in the stored history. */
function buildBody(conv: AgentConversation): string {
  const messages = conv.messages.map((m) => m);
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    const content = messages[i].content.slice();
    const last = content.length - 1;
    if (last >= 0) content[last] = { ...content[last], cache_control: { type: 'ephemeral' } };
    messages[i] = { role: 'user', content };
    break;
  }
  const body: Record<string, unknown> = {
    model: conv.model,
    max_tokens: MAX_TOKENS,
    stream: true,
    thinking: { type: 'adaptive' },
    output_config: { effort: EFFORT },
  };
  if (conv.system.length) body.system = conv.system;
  if (conv.tools.length) body.tools = conv.tools;
  body.messages = messages;
  return JSON.stringify(body);
}

// ─── One streamed request ───────────────────────────────────────────────────

interface AssembledMessage {
  content: Block[];
  stopReason: string;
  model: string;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AbortedError(false, 'first'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError(false, 'first'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

async function streamOnce(
  conv: AgentConversation,
  apiKey: string,
  callbacks: AgentCallbacks,
  signal: AbortSignal | undefined,
): Promise<AssembledMessage> {
  const controller = new AbortController();
  let timedOut = false;
  let phase: 'first' | 'idle' = 'first';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ms);
  };
  const onCallerAbort = () => controller.abort();
  if (signal?.aborted) throw new AbortedError(false, 'first');
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  arm(FIRST_BYTE_TIMEOUT_MS);

  const aborted = () => new AbortedError(timedOut, phase);

  try {
    let response: Response;
    try {
      response = await fetch(apiUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: buildBody(conv),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) throw aborted();
      throw new AgentRequestError(
        `Unable to reach the Claude API. Please check your internet connection and try again. (${err instanceof Error ? err.message : String(err)})`,
        0,
        'network',
        false,
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const { type, message } = parseErrorBody(text);
      const retryable = response.status === 429 || response.status === 529 || type === 'overloaded_error';
      const retryAfter = Number(response.headers.get('retry-after'));
      throw new AgentRequestError(
        message || `HTTP ${response.status}`,
        response.status,
        type,
        retryable,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null,
      );
    }
    if (!response.body) {
      throw new AgentRequestError('The API returned an empty response.', response.status, 'api_error', true);
    }

    phase = 'idle';
    arm(IDLE_TIMEOUT_MS);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const content: Block[] = [];
    const partialJson = new Map<number, string>();
    let stopReason = '';
    let model = conv.model;
    let finished = false;
    // Finished text blocks are reported only once the whole reply arrived,
    // so a retried request never reports the same text twice.
    const finishedTexts: string[] = [];
    const usage: AgentUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const readUsage = (u: unknown) => {
      if (!u || typeof u !== 'object') return;
      const r = u as Record<string, unknown>;
      // Counts are cumulative: later events replace earlier ones.
      if ('input_tokens' in r) usage.inputTokens = num(r.input_tokens);
      if ('output_tokens' in r) usage.outputTokens = num(r.output_tokens);
      if ('cache_read_input_tokens' in r) usage.cacheReadTokens = num(r.cache_read_input_tokens);
      if ('cache_creation_input_tokens' in r) usage.cacheWriteTokens = num(r.cache_creation_input_tokens);
    };

    const handle = (ev: Record<string, unknown>) => {
      const index = typeof ev.index === 'number' ? ev.index : -1;
      switch (ev.type) {
        case 'message_start': {
          const msg = (ev.message ?? {}) as Record<string, unknown>;
          if (typeof msg.model === 'string') model = msg.model;
          readUsage(msg.usage);
          break;
        }
        case 'content_block_start': {
          const block = { ...(ev.content_block as Block) };
          if (block.type === 'text' && typeof block.text !== 'string') block.text = '';
          if (block.type === 'thinking' && typeof block.thinking !== 'string') block.thinking = '';
          if (block.type === 'tool_use') {
            partialJson.set(index, '');
            callbacks.onToolWriting?.(String(block.name));
          }
          content[index] = block;
          break;
        }
        case 'content_block_delta': {
          const block = content[index];
          const delta = (ev.delta ?? {}) as Record<string, unknown>;
          if (!block) break;
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            block.text = String(block.text ?? '') + delta.text;
            callbacks.onTextDelta?.(delta.text);
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            partialJson.set(index, (partialJson.get(index) ?? '') + delta.partial_json);
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            block.thinking = String(block.thinking ?? '') + delta.thinking;
          } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
            block.signature = String(block.signature ?? '') + delta.signature;
          }
          // Unknown delta types are ignored, as the API docs ask.
          break;
        }
        case 'content_block_stop': {
          const block = content[index];
          if (!block) break;
          if (partialJson.has(index)) {
            const raw = partialJson.get(index) ?? '';
            partialJson.delete(index);
            try {
              block.input = raw ? JSON.parse(raw) : {};
            } catch {
              // Kept as text so the tool step can answer with an error
              // instead of the whole turn failing.
              block.input = {};
              block.__badJson = raw;
            }
            if (!('__badJson' in block)) callbacks.onToolWritten?.(toolCallOf(block));
          }
          if (block.type === 'text') finishedTexts.push(String(block.text ?? ''));
          break;
        }
        case 'message_delta': {
          const delta = (ev.delta ?? {}) as Record<string, unknown>;
          if (typeof delta.stop_reason === 'string') stopReason = delta.stop_reason;
          readUsage(ev.usage);
          break;
        }
        case 'message_stop':
          finished = true;
          break;
        case 'error': {
          const e = (ev.error ?? {}) as Record<string, unknown>;
          const type = typeof e.type === 'string' ? e.type : 'api_error';
          const message = typeof e.message === 'string' ? e.message : 'The stream reported an error.';
          throw new AgentRequestError(message, type === 'overloaded_error' ? 529 : 500, type, RETRYABLE_STREAM_ERRORS.has(type));
        }
        // ping and unknown event types: ignore.
      }
    };

    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (controller.signal.aborted) throw aborted();
        throw new AgentRequestError(
          `The reply stream broke off (${err instanceof Error ? err.message : String(err)}).`,
          0,
          'stream_dropped',
          true,
        );
      }
      if (chunk.done) break;
      arm(IDLE_TIMEOUT_MS);
      buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = frame
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }
        handle(ev);
      }
      if (controller.signal.aborted) throw aborted();
    }

    if (controller.signal.aborted) throw aborted();
    if (!finished) {
      throw new AgentRequestError('The reply stream ended before the message was complete.', 0, 'stream_dropped', true);
    }
    for (const text of finishedTexts) callbacks.onAssistantText?.(text);
    callbacks.onUsage?.(usage);
    return { content: content.filter((b): b is Block => Boolean(b)), stopReason, model };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCallerAbort);
    // Closes the connection when a stream error event or a parse failure
    // ended the read early; a no-op after a complete reply.
    controller.abort();
  }
}

/** One request with the retry ladder and the once-per-conversation model
 *  resolution. */
async function requestWithRetries(
  conv: AgentConversation,
  apiKey: string,
  callbacks: AgentCallbacks,
  signal: AbortSignal | undefined,
): Promise<AssembledMessage> {
  let attempt = 0;
  for (;;) {
    try {
      const msg = await streamOnce(conv, apiKey, callbacks, signal);
      conv.modelResolved = true;
      return msg;
    } catch (err) {
      if (err instanceof AbortedError) throw err;
      if (!(err instanceof AgentRequestError)) throw err;

      if (!conv.modelResolved && conv.model === RESEARCH_AGENT_MODEL && isModelAccessFailure(err, conv.model)) {
        console.warn(`[claudeAgent] ${conv.model} is not available on this API key (${err.status}). Using ${RESEARCH_AGENT_FALLBACK_MODEL} for this conversation.`);
        conv.model = RESEARCH_AGENT_FALLBACK_MODEL;
        conv.modelResolved = true;
        continue;
      }

      if (err.retryable && attempt < MAX_RETRIES) {
        attempt++;
        const backoff = Math.min(5000 * Math.pow(2, attempt - 1), 60_000) + Math.random() * 2000;
        const delayMs = Math.max(backoff, err.retryAfterMs ?? 0);
        console.log(`[claudeAgent] ${err.errorType || err.status}: retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempt}/${MAX_RETRIES})`);
        callbacks.onRetry?.(err.errorType || `HTTP ${err.status}`, delayMs);
        await sleep(delayMs, signal);
        continue;
      }

      if (err.errorType === 'network') throw new Error(err.message);
      if (err.errorType === 'stream_dropped') throw new Error(`${err.message} Please try again.`);
      throw new Error(friendlyHttpError(err.status, err.errorType, err.message));
    }
  }
}

// ─── The loop ───────────────────────────────────────────────────────────────

function textOf(content: Block[]): string {
  return content
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text ?? ''))
    .join('\n\n');
}

function toolCallOf(b: Block): ToolCall {
  return {
    id: String(b.id),
    name: String(b.name),
    input: (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>,
  };
}

function toolCallsOf(content: Block[]): Array<{ call: ToolCall; badJson: string | null }> {
  return content
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ call: toolCallOf(b), badJson: typeof b.__badJson === 'string' ? b.__badJson : null }));
}

/** The assistant message as it goes back to the API: every block unchanged,
 *  minus the local marker for unparseable tool input. */
function storedContent(content: Block[]): Block[] {
  return content.map((b) => {
    if (!('__badJson' in b)) return b;
    const copy = { ...b };
    delete copy.__badJson;
    return copy;
  });
}

/** After a cancel or a failure, leave history the API will accept: drop a
 *  trailing assistant turn whose tool calls were never answered. A trailing
 *  user message stays; the next user message simply follows it. */
function dropUnfinishedTurn(conv: AgentConversation): void {
  const last = conv.messages[conv.messages.length - 1];
  if (last && last.role === 'assistant' && last.content.some((b) => b.type === 'tool_use')) {
    conv.messages.pop();
  }
}

export async function runAgentTurn(
  conv: AgentConversation,
  userText: string,
  opts: {
    apiKey: string;
    executeTool: (call: ToolCall, signal: AbortSignal) => Promise<ToolOutcome>;
    callbacks?: AgentCallbacks;
    signal?: AbortSignal;
    maxToolRounds?: number;
  },
): Promise<{ stopReason: string; finalText: string; rounds: number }> {
  const callbacks = opts.callbacks ?? {};
  const maxRounds = opts.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  // executeTool always gets a signal; a private one when the caller has none.
  const toolSignal = opts.signal ?? new AbortController().signal;
  if (opts.signal?.aborted) throw new Error(CANCELLED);

  conv.messages.push({ role: 'user', content: [{ type: 'text', text: userText }] });

  let rounds = 0;
  let modelReported = false;
  try {
    for (;;) {
      const msg = await requestWithRetries(conv, opts.apiKey, callbacks, opts.signal);
      if (!modelReported) {
        modelReported = true;
        callbacks.onModel?.(conv.model);
      }
      conv.messages.push({ role: 'assistant', content: storedContent(msg.content) });
      const calls = toolCallsOf(msg.content);

      if (msg.stopReason === 'max_tokens' && calls.length) {
        // The tool input may be cut short: never run it.
        dropUnfinishedTurn(conv);
        throw new Error(
          `The reply hit the ${MAX_TOKENS}-token output limit while writing a tool call, so the call was not run. Send a smaller request, for example fewer ads at a time.`,
        );
      }

      if (msg.stopReason === 'pause_turn') {
        // Only server tools pause; send the history back to let it continue.
        continue;
      }

      if (msg.stopReason !== 'tool_use' || !calls.length) {
        return { stopReason: msg.stopReason || 'end_turn', finalText: textOf(msg.content), rounds };
      }

      if (rounds >= maxRounds) {
        dropUnfinishedTurn(conv);
        return { stopReason: 'max_tool_rounds', finalText: textOf(msg.content), rounds };
      }
      rounds++;

      // One after another, all answers in ONE user message.
      const results: Block[] = [];
      const begun = new Map<string, number>();
      for (const { call, badJson } of calls) {
        if (opts.signal?.aborted) throw new AbortedError(false, 'first');
        const index = (begun.get(call.name) ?? 0) + 1;
        begun.set(call.name, index);
        callbacks.onToolStart?.(call, { index, total: calls.filter((c) => c.call.name === call.name).length });
        const started = Date.now();
        let outcome: ToolOutcome;
        if (badJson !== null) {
          outcome = { content: `The tool input was not valid JSON, so the tool was not run: ${badJson.slice(0, 500)}`, isError: true };
        } else {
          try {
            outcome = await opts.executeTool(call, toolSignal);
          } catch (err) {
            if (opts.signal?.aborted) throw new AbortedError(false, 'first');
            outcome = { content: err instanceof Error ? err.message : String(err), isError: true };
          }
        }
        callbacks.onToolEnd?.(call, outcome, Date.now() - started);
        const result: Block = { type: 'tool_result', tool_use_id: call.id, content: outcome.content };
        if (outcome.isError) result.is_error = true;
        results.push(result);
      }
      if (opts.signal?.aborted) throw new AbortedError(false, 'first');
      conv.messages.push({ role: 'user', content: results });
    }
  } catch (err) {
    dropUnfinishedTurn(conv);
    if (err instanceof AbortedError) throw new Error(err.message);
    throw err;
  }
}
