/**
 * Server-sent events, read by hand: the browser's EventSource cannot send
 * the bearer token, so the client reads the stream with fetch and feeds the
 * text here.
 *
 * createSseParser follows the event-stream rules: lines end in \n, \r\n or
 * \r (a \r\n split across two chunks counts once); a line starting with ':'
 * is a comment (the helper's heartbeat); `field: value` lines build a frame
 * (one leading space dropped); a blank line hands the frame over when it has
 * data. toProgressEvent turns a frame into one typed event.
 *
 * Pure: no browser APIs (checked by scripts/dev/check-engine-client.mjs).
 */

import type { EngineQuestion, ProgressEvent, TaskStatus } from './engineTypes';

export interface SseFrame {
  /** 'message' when the frame named none. */
  event: string;
  /** The data lines joined with \n. */
  data: string;
  /** The frame's id, or null when it set none. */
  id: string | null;
  /** A `retry:` value in milliseconds, or null. */
  retry: number | null;
}

export interface SseParser {
  /** Feeds the next piece of decoded text. */
  push(text: string): void;
  /** The stream ended: a last frame with no blank line after it is dropped, as the rules say. */
  end(): void;
}

export function createSseParser(onFrame: (frame: SseFrame) => void): SseParser {
  let buffer = '';
  /** The last chunk ended in \r: a \n at the start of the next one belongs to it. */
  let skipLeadingLf = false;
  let event = '';
  let data: string[] = [];
  let hasData = false;
  let id: string | null = null;
  let retry: number | null = null;

  const reset = () => {
    event = '';
    data = [];
    hasData = false;
    id = null;
    retry = null;
  };

  const line = (text: string) => {
    if (text === '') {
      if (hasData) onFrame({ event: event || 'message', data: data.join('\n'), id, retry });
      else if (retry !== null) onFrame({ event: 'retry', data: '', id, retry });
      reset();
      return;
    }
    if (text.startsWith(':')) return; // a comment: heartbeat
    const colon = text.indexOf(':');
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'event':
        event = value;
        break;
      case 'data':
        data.push(value);
        hasData = true;
        break;
      case 'id':
        if (!value.includes('\0')) id = value;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) retry = Number(value);
        break;
      default:
        break; // unknown fields are ignored
    }
  };

  return {
    push(text: string) {
      if (!text) return;
      if (skipLeadingLf && text.startsWith('\n')) text = text.slice(1);
      skipLeadingLf = false;
      buffer += text;
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer[i];
        if (ch !== '\n' && ch !== '\r') continue;
        line(buffer.slice(start, i));
        if (ch === '\r') {
          if (i + 1 < buffer.length) {
            if (buffer[i + 1] === '\n') i++;
          } else {
            skipLeadingLf = true;
          }
        }
        start = i + 1;
      }
      buffer = buffer.slice(start);
    },
    end() {
      buffer = '';
      skipLeadingLf = false;
      reset();
    },
  };
}

// ─── Frames → events ────────────────────────────────────────────────────────

const TASK_STATUSES = new Set<string>(['queued', 'reference', 'planning', 'writing', 'reviewing', 'delivered', 'question', 'failed']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function toQuestion(v: Record<string, unknown>): EngineQuestion | null {
  const src = isRecord(v.question) ? v.question : v;
  const id = str(src.id) ?? str(src.questionId);
  const text = str(src.question) ?? str(src.text) ?? str(src.message);
  if (!id || !text) return null;
  const q: EngineQuestion = { id, question: text };
  const task = str(src.task) ?? str(src.taskName);
  if (task) q.task = task;
  if (Array.isArray(src.options)) q.options = src.options.filter((o): o is string => typeof o === 'string');
  if (typeof src.answered === 'boolean') q.answered = src.answered;
  const answer = str(src.answer);
  if (answer !== null) q.answer = answer;
  return q;
}

/**
 * One frame → one event. The helper sends `event: <type>` with a JSON
 * object as data (plus `at`). Mapped: progress and engine (a line), status
 * (a task's status; a status with no task status, such as a review's
 * 'running', stays other), question, working (a row the engine is
 * rewriting), done, and error (a review that stopped: done, not ok).
 * Anything else (created, waiting, answered), or data that is not JSON,
 * arrives as 'other'. Returns null for frames that carry nothing.
 */
export function toProgressEvent(frame: SseFrame): ProgressEvent | null {
  if (frame.event === 'retry' && !frame.data) return null;
  let parsed: unknown = null;
  try {
    parsed = frame.data ? JSON.parse(frame.data) : {};
  } catch {
    parsed = null;
  }
  const idNum = frame.id !== null && /^\d+$/.test(frame.id) ? Number(frame.id) : null;
  if (!isRecord(parsed)) {
    return { type: 'other', id: idNum, at: null, event: frame.event, data: { text: frame.data } };
  }
  const d = parsed;
  const base = { id: idNum, at: str(d.at) };
  const task = str(d.task) ?? str(d.taskName);
  switch (frame.event) {
    case 'progress':
    case 'engine':
    case 'line': {
      const line = str(d.line) ?? str(d.text) ?? str(d.message);
      if (line === null) break;
      return { ...base, type: 'progress', line, task, stage: str(d.stage) };
    }
    case 'status':
    case 'task': {
      const status = str(d.status);
      if (!status || !TASK_STATUSES.has(status)) break;
      return { ...base, type: 'status', task, status: status as TaskStatus, briefId: str(d.briefId), line: str(d.line) };
    }
    case 'question': {
      const question = toQuestion(d);
      if (!question) break;
      return { ...base, type: 'question', question };
    }
    case 'working': {
      const state = str(d.state);
      if (state !== 'start' && state !== 'done' && state !== 'failed') break;
      return { ...base, type: 'working', rowId: str(d.rowId), target: str(d.target), state, message: str(d.message) };
    }
    case 'done':
    case 'end':
    case 'error': {
      const status = str(d.status) ?? str(d.state);
      const ok = typeof d.ok === 'boolean' ? d.ok : frame.event !== 'error' && status !== 'failed' && status !== 'cancelled';
      return { ...base, type: 'done', ok, status, message: str(d.message) ?? str(d.error) };
    }
    default:
      break;
  }
  return { ...base, type: 'other', event: frame.event, data: d };
}
