// An event log per job (a batch, a review): kept in memory and in events.jsonl, served as
// server-sent events with a heartbeat and a replay of everything already produced.
import fs from 'node:fs';

const HEARTBEAT_MS = 15000;
const logs = new Map();

export class EventLog {
  constructor(file) {
    this.file = file;
    this.items = [];
    this.clients = new Set();
    this.closed = false;
    if (file && fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { this.items.push(JSON.parse(line)); } catch { /* skip a torn line */ }
      }
    }
  }

  get lastId() { return this.items.length ? this.items[this.items.length - 1].id : 0; }

  emit(type, data) {
    const ev = { id: this.lastId + 1, type, at: new Date().toISOString(), data };
    this.items.push(ev);
    if (this.file) { try { fs.appendFileSync(this.file, JSON.stringify(ev) + '\n'); } catch { /* disk issue: keep serving from memory */ } }
    for (const c of this.clients) write(c, ev);
    return ev;
  }

  // Serves this log on an open response. `after` = last event id the client already has.
  serve(req, res, after = 0, headers = {}) {
    res.writeHead(200, {
      ...headers,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    for (const ev of this.items) if (ev.id > after) write(res, ev);
    this.clients.add(res);
    const beat = setInterval(() => { try { res.write(`: heartbeat ${Date.now()}\n\n`); } catch { /* closed */ } }, HEARTBEAT_MS);
    const drop = () => { clearInterval(beat); this.clients.delete(res); };
    req.on('close', drop);
    res.on('close', drop);
  }
}

function write(res, ev) {
  try { res.write(`id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify({ ...ev.data, at: ev.at })}\n\n`); } catch { /* closed */ }
}

export function logFor(key, file) {
  let l = logs.get(key);
  if (!l) { l = new EventLog(file); logs.set(key, l); }
  return l;
}
