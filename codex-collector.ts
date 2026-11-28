import { readdir, stat, open } from "node:fs/promises";
import { join } from "node:path";
import type Database from "better-sqlite3";
type State = {
  session: string;
  model: string;
  project: string;
  native: number;
  fork: boolean;
  started: number;
  last: number[] | null;
  epoch: number;
};
const empty = (): State => ({
  session: "",
  model: "unknown",
  project: "",
  native: 0,
  fork: false,
  started: 0,
  last: null,
  epoch: 0,
});
const values = (u: any) =>
  ["input_tokens", "cached_input_tokens", "output_tokens"].map((k) =>
    typeof u?.[k] === "number" && Number.isFinite(u[k])
      ? Math.max(0, Math.floor(u[k]))
      : 0,
  );
export function codexRecord(r: any, s: State) {
  const p = r?.payload;
  if (r.type === "session_meta" && p?.id) {
    s.session = String(p.id);
    s.project = String(p.cwd || "");
    s.fork = !!p.forked_from_id;
    s.started = Date.parse(r.timestamp) || 0;
    s.native = typeof p.source === "object" && !!p.source?.subagent ? 1 : 0;
  }
  if (r.type === "turn_context" && p?.model) s.model = String(p.model);
  if (
    r.type !== "event_msg" ||
    p?.type !== "token_count" ||
    !p.info?.total_token_usage ||
    !s.session
  )
    return null;
  const timestamp = Date.parse(r.timestamp);
  if (!Number.isFinite(timestamp)) return null;
  const next = values(p.info.total_token_usage);
  const prior = s.last;
  s.last = next;
  if (prior && next.every((v, i) => v === prior[i])) return null;
  if (s.fork && timestamp < s.started) return null;
  const reset = !!prior && next.some((v, i) => v < prior[i]);
  if (reset) s.epoch++;
  const delta =
    prior && !reset
      ? next.map((v, i) => v - prior[i])
      : s.fork || reset
        ? values(p.info.last_token_usage)
        : next;
  if (!delta.some((v) => v > 0)) return null;
  const [input, cached, output] = delta;
  return {
    id: `codex:${s.session}:${s.epoch}:${next.join(":")}`,
    session: s.session,
    agent: "",
    timestamp,
    model: s.model,
    project: s.project,
    native: s.native,
    input: Math.max(0, input - cached),
    read: Math.min(input, cached),
    write: 0,
    output,
    provider: "codex",
  };
}
export class CodexCollector {
  constructor(
    private db: Database.Database,
    private root: string,
  ) {}
  async scan(signal?: AbortSignal) {
    const files: string[] = [];
    let failed = 0,
      pending = false,
      remaining = 12 * 1024 * 1024;
    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") failed++;
        return;
      }
      for (const e of entries) {
        if (signal?.aborted) return;
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.isFile() && e.name.endsWith(".jsonl")) files.push(p);
      }
    };
    await walk(join(this.root, "sessions"));
    await walk(join(this.root, "archived_sessions"));
    const cursor = this.db.prepare("SELECT * FROM codex_cursors WHERE path=?");
    const save = this.db.prepare(
      "INSERT OR REPLACE INTO codex_cursors(path,inode,offset,state,skipping) VALUES(?,?,?,?,?)",
    );
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO calls(id,session,agent,timestamp,model,project,native,input,read,write,output,provider) VALUES(@id,@session,@agent,@timestamp,@model,@project,@native,@input,@read,@write,@output,@provider)",
    );
    const issue = this.db.prepare(
      "INSERT OR REPLACE INTO scan_issues(path,reason) VALUES(?,?)",
    );
    for (const path of files) {
      if (signal?.aborted) break;
      const st = await stat(path).catch(() => null);
      if (!st) continue;
      const old = cursor.get(path) as any;
      const valid = old && old.inode === st.ino && old.offset <= st.size;
      const offset = valid ? old.offset : 0;
      const state: State = valid ? JSON.parse(old.state) : empty();
      if (offset === st.size) continue;
      if (remaining <= 0) {
        pending = true;
        break;
      }
      const length = Math.min(remaining, st.size - offset, 4 * 1024 * 1024);
      remaining -= length;
      const f = await open(path, "r").catch(() => null);
      if (!f) {
        failed++;
        continue;
      }
      let bytes: Buffer;
      try {
        const b = Buffer.alloc(length);
        const r = await f.read(b, 0, length, offset);
        bytes = b.subarray(0, r.bytesRead);
      } finally {
        await f.close();
      }
      const end = bytes.lastIndexOf(10);
      if (end < 0) {
        pending = true;
        if (length === 4 * 1024 * 1024 && st.size > offset + length) {
          save.run(path, st.ino, offset + length, JSON.stringify(state), 1);
          issue.run(path, "oversize Codex row");
          failed++;
        }
        continue;
      }
      this.db.transaction(() => {
        for (const line of bytes
          .subarray(valid && old.skipping ? bytes.indexOf(10) + 1 : 0, end + 1)
          .toString("utf8")
          .split("\n")) {
          if (!line) continue;
          try {
            const row = codexRecord(JSON.parse(line), state);
            if (row) insert.run(row);
          } catch {
            issue.run(path, "invalid Codex JSONL row");
            failed++;
          }
        }
        save.run(path, st.ino, offset + end + 1, JSON.stringify(state), 0);
      })();
      if (offset + end + 1 < st.size) pending = true;
    }
    failed = Math.max(
      failed,
      (
        this.db
          .prepare(
            "SELECT count(*) n FROM scan_issues WHERE reason LIKE '%Codex%'",
          )
          .get() as { n: number }
      ).n,
    );
    return { pending, failed, files: files.length };
  }
}
