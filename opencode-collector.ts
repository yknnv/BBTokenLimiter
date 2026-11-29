import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import type Database from "better-sqlite3";
export type ReadDatabase = {
  prepare(sql: string): {
    all(...args: any[]): any[];
    get(...args: any[]): any;
  };
  exec(sql: string): unknown;
  close(): void;
};
export function openReadOnly(path: string): ReadDatabase {
  const nativeRequire = createRequire(import.meta.url);
  try {
    const { DatabaseSync } = nativeRequire("node:sqlite");
    return new DatabaseSync(path, { readOnly: true });
  } catch (first) {
    try {
      const { Database } = nativeRequire("bun:sqlite");
      return new Database(path, { readonly: true, create: false });
    } catch {
      throw first;
    }
  }
}
type SourceRow = {
  id: string;
  session: string;
  timestamp: number;
  updated: number;
  model: string | null;
  route: string | null;
  input: number | null;
  output: number | null;
  reasoning: number | null;
  read: number | null;
  write: number | null;
  hasUsage: number;
  project: string | null;
  parent: string | null;
  sessionCreated: number;
};
const count = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
export function openCodeRecord(r: SourceRow, format: "v1" | "v2") {
  if (
    !r.id ||
    !r.session ||
    !r.hasUsage ||
    !Number.isFinite(r.timestamp) ||
    r.timestamp < r.sessionCreated
  )
    return null;
  return {
    id: "opencode:" + r.id,
    session: r.session,
    agent: "",
    timestamp: r.timestamp,
    model: (r.route ? r.route + "/" : "") + (r.model || "unknown"),
    project: r.project || "",
    native: 0,
    input: count(r.input),
    write: count(r.write),
    read: count(r.read),
    output: count(r.output) + (format === "v2" ? count(r.reasoning) : 0),
    provider: "acp-opencode",
  };
}
/** Bounded metadata queries only: never selects prompts, part text, blobs or credentials. */
export class OpenCodeCollector {
  private next = 0;
  private result = {
    pending: false,
    failed: 0,
    files: 0,
    status: "not_installed",
  };
  constructor(
    private db: Database.Database,
    private path: string,
    private open: (path: string) => ReadDatabase = openReadOnly,
  ) {}
  async scan(signal?: AbortSignal, force = false) {
    if (!force && Date.now() < this.next) return this.result;
    this.next = Date.now() + 10000;
    const st = await stat(this.path).catch(() => null);
    if (!st)
      return (this.result = {
        pending: false,
        failed: 0,
        files: 0,
        status: "not_installed",
      });
    let source: ReadDatabase | null = null;
    try {
      source = this.open(this.path);
      source.exec(
        "PRAGMA query_only=ON;PRAGMA busy_timeout=1000;PRAGMA cache_size=-2048",
      );
      const names = new Set(
        source
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => r.name),
      );
      const format =
        names.has("session_message") && names.has("session_v2")
          ? "v2"
          : names.has("message") && names.has("session")
            ? "v1"
            : null;
      if (!format)
        return (this.result = {
          pending: false,
          failed: 1,
          files: 1,
          status: "unsupported_schema",
        });
      const messages = format === "v2" ? "session_message" : "message",
        sessions = format === "v2" ? "session_v2" : "session";
      const role =
        format === "v2"
          ? "m.type='assistant'"
          : "json_extract(m.data,'$.role')='assistant'";
      const model =
        format === "v2"
          ? "json_extract(m.data,'$.model.id')"
          : "json_extract(m.data,'$.modelID')";
      const route =
        format === "v2"
          ? "json_extract(m.data,'$.model.providerID')"
          : "json_extract(m.data,'$.providerID')";
      const columns = `m.id,m.session_id session,m.time_created timestamp,m.time_updated updated,${model} model,${route} route,json_extract(m.data,'$.tokens.input') input,json_extract(m.data,'$.tokens.output') output,json_extract(m.data,'$.tokens.reasoning') reasoning,json_extract(m.data,'$.tokens.cache.read') read,json_extract(m.data,'$.tokens.cache.write') write,CASE WHEN json_type(m.data,'$.tokens')='object' THEN 1 ELSE 0 END hasUsage,s.directory project,s.parent_id parent,s.time_created sessionCreated`;
      let cursor = this.db
        .prepare("SELECT * FROM opencode_cursors WHERE path=?")
        .get(this.path) as
        | { inode: number; updated: number; id: string; swept: number }
        | undefined;
      if (!cursor || cursor.inode !== st.ino)
        cursor = { inode: st.ino, updated: 0, id: "", swept: Date.now() };
      // Periodic reconciliation also catches late changes to old projection rows.
      if (Date.now() - cursor.swept > 1800000)
        cursor = { ...cursor, updated: 0, id: "", swept: Date.now() };
      const rows = source
        .prepare(
          `SELECT ${columns} FROM ${messages} m LEFT JOIN ${sessions} s ON s.id=m.session_id WHERE (m.time_updated>? OR (m.time_updated=? AND m.id>?)) AND ${role} ORDER BY m.time_updated,m.id LIMIT 501`,
        )
        .all(cursor.updated, cursor.updated, cursor.id) as SourceRow[];
      const tail = source
        .prepare(
          `SELECT ${columns} FROM ${messages} m LEFT JOIN ${sessions} s ON s.id=m.session_id WHERE ${role} ORDER BY m.time_created DESC,m.id DESC LIMIT 128`,
        )
        .all() as SourceRow[];
      const batch = rows.slice(0, 500);
      const upsert = this.db.prepare(
        `INSERT INTO calls(id,session,agent,timestamp,model,project,native,input,write,read,output,provider) VALUES(@id,@session,@agent,@timestamp,@model,@project,@native,@input,@write,@read,@output,@provider) ON CONFLICT(id) DO UPDATE SET session=excluded.session,agent=excluded.agent,native=excluded.native,model=excluded.model,input=max(input,excluded.input),write=max(write,excluded.write),read=max(read,excluded.read),output=max(output,excluded.output)`,
      );
      const mapped = this.db.prepare(
        "SELECT 1 FROM session_threads WHERE session=?",
      );
      const ancestry = source.prepare(
        `SELECT parent_id parent FROM ${sessions} WHERE id=?`,
      );
      const root = (r: SourceRow) => {
        if (mapped.get(r.session) || !r.parent)
          return { session: r.session, native: 0, agent: "" };
        let id = r.parent;
        const seen = new Set([r.session]);
        for (let i = 0; i < 32 && !seen.has(id); i++) {
          seen.add(id);
          if (mapped.get(id)) break;
          const p = ancestry.get(id)?.parent;
          if (!p) break;
          id = p;
        }
        return { session: id, native: 1, agent: r.session };
      };
      if (signal?.aborted) return this.result;
      this.db.transaction(() => {
        for (const r of [...batch, ...tail]) {
          const record = openCodeRecord(r, format);
          if (record) upsert.run({ ...record, ...root(r) });
        }
        const last = batch.at(-1);
        this.db
          .prepare(
            "INSERT OR REPLACE INTO opencode_cursors(path,inode,updated,id,swept) VALUES(?,?,?,?,?)",
          )
          .run(
            this.path,
            st.ino,
            last?.updated ?? cursor!.updated,
            last?.id ?? cursor!.id,
            cursor!.swept,
          );
      })();
      return (this.result = {
        pending: rows.length > 500,
        failed: 0,
        files: 1,
        status: "ok",
      });
    } catch {
      return (this.result = {
        pending: false,
        failed: 1,
        files: 1,
        status: "read_failed",
      });
    } finally {
      source?.close();
    }
  }
}
