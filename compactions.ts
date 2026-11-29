import type Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { setTimeout as sleep } from "node:timers/promises";
import { supportsCompaction } from "./providers";
type Threads = BbPluginApi["sdk"]["threads"];
type Job = {
  thread: string;
  status: string;
  manual: number;
  resume: number;
  requested_at: number;
  completed_at: number | null;
  before_tokens: number | null;
  after_tokens: number | null;
  error: string | null;
};
/** Compaction runs outside dispatch hooks; BB retains and retries queued user input. */
export class Compactions {
  constructor(
    private db: Database.Database,
    private threads: Pick<
      Threads,
      "get" | "context" | "stop" | "compact" | "events" | "send"
    >,
    private active: Set<string>,
    private options: {
      guard: (id: string) => Promise<void>;
      limit: () => number;
      autoEnabled: () => boolean;
      pollMs?: number;
      timeoutMs?: number;
    },
  ) {
    db.prepare(
      "UPDATE compactions SET status='failed',error='Compaction was interrupted by a server restart. Check context before retrying.' WHERE status='running'",
    ).run();
  }
  status(thread: string) {
    return this.db
      .prepare("SELECT * FROM compactions WHERE thread=?")
      .get(thread) as Job | undefined;
  }
  async enqueue(thread: string, manual: boolean, resume: boolean) {
    const prior = this.status(thread);
    if (prior && ["queued", "running"].includes(prior.status)) return;
    if (!manual && prior?.status === "failed")
      throw new Error(
        prior.error ||
          "Automatic compaction failed; retry manually or start a fresh thread.",
      );
    if (
      !manual &&
      prior?.completed_at &&
      Date.now() - prior.completed_at < 60000
    )
      throw new Error(
        "Context reached the threshold again just after compaction. Raise the threshold or start a fresh thread.",
      );
    const t = await this.threads.get({ threadId: thread });
    if (!supportsCompaction(t.providerId))
      throw new Error("This provider does not support BB context compaction.");
    await this.options.guard(thread);
    if (["queued", "running"].includes(this.status(thread)?.status || ""))
      return;
    this.db
      .prepare(
        "INSERT INTO compactions(thread,status,manual,resume,requested_at,completed_at,before_tokens,after_tokens,error) VALUES(?,'queued',?,?,?,NULL,NULL,NULL,NULL) ON CONFLICT(thread) DO UPDATE SET status='queued',manual=excluded.manual,resume=excluded.resume,requested_at=excluded.requested_at,completed_at=NULL,before_tokens=NULL,after_tokens=NULL,error=NULL",
      )
      .run(thread, Number(manual), Number(resume), Date.now());
  }
  async step(signal?: AbortSignal) {
    const job = this.db
      .prepare(
        "SELECT * FROM compactions WHERE status='queued' ORDER BY requested_at LIMIT 1",
      )
      .get() as Job | undefined;
    if (!job) return;
    if (!job.manual && !this.options.autoEnabled()) {
      this.db
        .prepare(
          "UPDATE compactions SET status='failed',error='Automatic compaction was disabled' WHERE thread=?",
        )
        .run(job.thread);
      return;
    }
    const id = job.thread;
    this.active.add(id);
    try {
      await this.options.guard(id);
      const before = await this.threads.context({ threadId: id, signal });
      const beforeTokens = before.usage?.usedTokens ?? null;
      let t = await this.threads.get({ threadId: id, signal });
      let goal: "none" | "active" | "paused" = "none";
      if (t.providerId === "codex")
        try {
          const events = await this.threads.events.list({
            threadId: id,
            types: ["thread/goal/updated", "thread/goal/cleared"],
            order: "desc",
            limit: "1",
            signal,
          });
          const event = events[0];
          if (event?.type === "thread/goal/updated")
            goal = event.data.status === "active" ? "active" : "paused";
        } catch {
          goal = "paused";
        }
      this.db
        .prepare(
          "UPDATE compactions SET status='running',before_tokens=? WHERE thread=?",
        )
        .run(beforeTokens, id);
      if (["active", "starting", "stopping"].includes(t.status)) {
        await this.threads.stop({ threadId: id, signal });
        const until = Date.now() + (this.options.timeoutMs ?? 20000);
        while (["active", "starting", "stopping"].includes(t.status)) {
          if (Date.now() >= until)
            throw new Error("Source thread did not stop");
          await sleep(this.options.pollMs ?? 500, undefined, { signal });
          t = await this.threads.get({ threadId: id, signal });
        }
      }
      let oldSeq = 0;
      try {
        const rows = await this.threads.events.list({
          threadId: id,
          types: ["thread/compacted"],
          order: "desc",
          limit: "1",
          signal,
        });
        oldSeq = rows[0]?.seq || 0;
      } catch {}
      await this.threads.compact({ threadId: id, signal });
      const until = Date.now() + (this.options.timeoutMs ?? 20000);
      let afterTokens: number | null = null,
        confirmed = false;
      do {
        const state = await this.threads.context({ threadId: id, signal });
        afterTokens = state.usage?.usedTokens ?? null;
        const target = this.options.limit();
        if (
          afterTokens !== null &&
          (beforeTokens === null || afterTokens < beforeTokens) &&
          (job.manual || target <= 0 || afterTokens < target)
        ) {
          confirmed = true;
          break;
        }
        if (afterTokens === null)
          try {
            const rows = await this.threads.events.list({
              threadId: id,
              types: ["thread/compacted"],
              order: "desc",
              limit: "1",
              signal,
            });
            if ((rows[0]?.seq || 0) > oldSeq) {
              confirmed = true;
              break;
            }
          } catch {}
        if (Date.now() >= until) break;
        await sleep(this.options.pollMs ?? 500, undefined, { signal });
      } while (!signal?.aborted);
      if (!confirmed) throw new Error("No confirmed context reduction");
      this.db
        .prepare(
          "UPDATE compactions SET status='done',completed_at=?,after_tokens=?,error=NULL WHERE thread=?",
        )
        .run(Date.now(), afterTokens, id);
      this.active.delete(id);
      const latest = await this.threads.get({ threadId: id, signal });
      if (
        job.resume &&
        latest.status === "idle" &&
        latest.queuedMessageCount === 0 &&
        goal !== "paused" &&
        (job.manual || this.options.autoEnabled())
      ) {
        try {
          await this.threads.send({
            threadId: id,
            mode: "start",
            input: [
              {
                type: "text",
                text:
                  goal === "active"
                    ? "/goal resume"
                    : "Continue the interrupted task after context compaction. Keep the existing workspace progress; do not restart the task from scratch.",
                mentions: [],
              },
            ],
          });
        } catch {
          this.db
            .prepare(
              "UPDATE compactions SET error='Context compacted; automatic resume was not accepted. Continue manually when limits allow.' WHERE thread=?",
            )
            .run(id);
        }
      }
    } catch {
      this.db
        .prepare(
          "UPDATE compactions SET status='failed',completed_at=?,error='Compaction did not complete with a confirmed context reduction. Check the thread; retry manually or choose a fresh thread.' WHERE thread=?",
        )
        .run(Date.now(), id);
    } finally {
      this.active.delete(id);
    }
  }
}
