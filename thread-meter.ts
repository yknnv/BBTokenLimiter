import type Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
type Threads = BbPluginApi["sdk"]["threads"];
export class ThreadMeter {
  private queue = new Set<string>();
  private offset = 0;
  private archived = false;
  private nextCatalog = 0;
  private catalogComplete = false;
  private lastError: string | null = null;
  constructor(
    private db: Database.Database,
    private threads: Pick<Threads, "list" | "context" | "events">,
  ) {}
  enqueue(id: string) {
    this.queue.add(id);
  }
  async step(signal?: AbortSignal) {
    if (Date.now() >= this.nextCatalog && !signal?.aborted) {
      try {
        const rows = await this.threads.list({
          includeHidden: true,
          archived: this.archived,
          limit: 100,
          offset: this.offset,
          signal,
        });
        const upsert = this.db.prepare(
          `INSERT INTO thread_index(id,title,project,parent,status,provider,archived,indexed_at,identity_seq) VALUES(?,?,?,?,?,?,?,0,0) ON CONFLICT(id) DO UPDATE SET title=excluded.title,project=excluded.project,parent=excluded.parent,status=excluded.status,provider=excluded.provider,archived=excluded.archived`,
        );
        for (const t of rows) {
          const prior = this.db
            .prepare("SELECT indexed_at FROM thread_index WHERE id=?")
            .get(t.id) as { indexed_at: number } | undefined;
          upsert.run(
            t.id,
            t.title || t.id,
            t.projectId,
            t.parentThreadId,
            t.status,
            t.providerId,
            Number(!!t.archivedAt),
          );
          if (
            !prior ||
            t.updatedAt > prior.indexed_at ||
            Date.now() - prior.indexed_at > 1800000
          )
            this.enqueue(t.id);
        }
        if (rows.length === 100) this.offset += rows.length;
        else if (!this.archived) {
          this.archived = true;
          this.offset = 0;
        } else {
          this.archived = false;
          this.offset = 0;
          this.nextCatalog = Date.now() + 60000;
          this.catalogComplete = true;
        }
        this.lastError = null;
      } catch {
        this.lastError = "BB thread index temporarily unavailable";
        this.nextCatalog = Date.now() + 30000;
      }
    }
    for (const id of [...this.queue].slice(0, 5)) {
      if (signal?.aborted) break;
      this.queue.delete(id);
      try {
        const row = this.db
          .prepare("SELECT identity_seq FROM thread_index WHERE id=?")
          .get(id) as { identity_seq: number } | undefined;
        if (!row) continue;
        const identities = await this.threads.events.list({
          threadId: id,
          types: ["thread/identity", "turn/started"],
          limit: "100",
          order: "asc",
          afterSeq: String(row.identity_seq),
          signal,
        });
        const link = this.db.prepare(
          "INSERT INTO session_threads(session,thread) VALUES(?,?) ON CONFLICT(session) DO NOTHING",
        );
        for (const event of identities)
          if (event.type === "thread/identity" || event.type === "turn/started")
            link.run(event.data.providerThreadId, id);
        const state = await this.threads.context({ threadId: id, signal });
        const usage = state.usage;
        if (usage?.snapshot?.providerSessionId)
          link.run(usage.snapshot.providerSessionId, id);
        this.db
          .prepare(
            "UPDATE thread_index SET context=?,estimated=?,indexed_at=?,identity_seq=? WHERE id=?",
          )
          .run(
            usage?.usedTokens ?? null,
            usage ? Number(usage.estimated) : null,
            Date.now(),
            identities.at(-1)?.seq ?? row.identity_seq,
            id,
          );
        if (identities.length === 100) this.enqueue(id);
      } catch {
        this.lastError =
          "Some thread identities could not be read; unmapped usage stays separate";
      }
    }
  }
  report(
    scope: { where: string; args: unknown[]; scoped: boolean } = {
      where: "1",
      args: [],
      scoped: false,
    },
  ) {
    const since = Date.now() - 86400000;
    const rows = this.db
      .prepare(
        `SELECT t.id,t.title,t.provider,t.project,t.parent,t.status,t.archived,t.context,t.estimated,t.indexed_at indexedAt,
      count(c.id) calls,coalesce(sum(c.native),0) nativeCalls,
      coalesce(sum(c.input),0) input,coalesce(sum(c.write),0) write,coalesce(sum(c.read),0) read,coalesce(sum(c.output),0) output,
      coalesce(sum(c.input+c.write+c.read+c.output),0) total,
      sum(CASE WHEN c.timestamp>=? THEN 1 ELSE 0 END) dayCalls,
      coalesce(sum(CASE WHEN c.timestamp>=? THEN c.input+c.write+c.read+c.output ELSE 0 END),0) dayTotal,
      coalesce(sum(CASE WHEN c.timestamp>=? THEN c.output ELSE 0 END),0) dayOutput,
      max(c.timestamp) lastAt,group_concat(DISTINCT c.model) models
      FROM thread_index t LEFT JOIN session_threads s ON s.thread=t.id LEFT JOIN calls c ON c.session=s.session AND (${scope.where})
      GROUP BY t.id HAVING count(c.id)>0 OR (${scope.scoped ? "0" : "1"} AND t.provider IN ('claude-code','codex','acp-opencode'))
      ORDER BY dayTotal DESC,total DESC LIMIT 200`,
      )
      .all(since, since, since, ...scope.args);
    const unmapped = this.db
      .prepare(
        `SELECT count(*) calls,coalesce(sum(input+write+read+output),0) total FROM calls c WHERE NOT EXISTS(SELECT 1 FROM session_threads s WHERE s.session=c.session) AND (${scope.where})`,
      )
      .get(...scope.args);
    return {
      rows,
      unmapped,
      pending: this.queue.size,
      catalogComplete: this.catalogComplete,
      error: this.lastError,
    };
  }
}
