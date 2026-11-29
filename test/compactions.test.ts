import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { Compactions } from "../compactions";
function setup(opts: any = {}) {
  const db = new Database(":memory:");
  db.exec(
    "CREATE TABLE compactions(thread TEXT PRIMARY KEY,status TEXT,manual INTEGER,resume INTEGER,requested_at INTEGER,completed_at INTEGER,before_tokens INTEGER,after_tokens INTEGER,error TEXT)",
  );
  let tokens = 150000,
    status = opts.status || "active",
    calls = 0;
  const sent: any[] = [];
  const active = new Set<string>();
  const threads: any = {
    get: async () => ({
      providerId: opts.provider || "claude-code",
      status,
      queuedMessageCount: opts.queued || 0,
    }),
    context: async () => ({ usage: { usedTokens: tokens } }),
    stop: async () => {
      status = "idle";
    },
    compact: async () => {
      calls++;
      if (!opts.noReduction) tokens = 30000;
    },
    events: {
      list: async ({ types }: any) =>
        types[0] === "thread/goal/updated" && opts.goal
          ? [{ type: "thread/goal/updated", data: { status: opts.goal } }]
          : [],
    },
    send: async (a: any) => {
      assert.equal(active.size, 0);
      sent.push(a);
    },
  };
  const options = {
    guard: async () => {
      if (opts.blocked) throw Error("Quota stop");
    },
    limit: () => 100000,
    autoEnabled: () => opts.enabled !== false,
    pollMs: 1,
    timeoutMs: 2,
  };
  return {
    db,
    threads,
    active,
    options,
    manager: new Compactions(db, threads, active, options),
    sent,
    calls: () => calls,
  };
}
test("compaction deduplicates parallel requests, confirms reduction and resumes once", async () => {
  const f = setup();
  try {
    await Promise.all([
      f.manager.enqueue("t", false, true),
      f.manager.enqueue("t", false, true),
    ]);
    await f.manager.step();
    assert.equal(f.calls(), 1);
    assert.equal(f.manager.status("t")?.status, "done");
    assert.equal(f.sent.length, 1);
    await assert.rejects(f.manager.enqueue("t", false, true), /just after/);
  } finally {
    f.db.close();
  }
});
test("queued original input prevents a duplicate continuation prompt", async () => {
  const f = setup({ queued: 1 });
  try {
    await f.manager.enqueue("t", false, true);
    await f.manager.step();
    assert.equal(f.sent.length, 0);
    assert.equal(f.manager.status("t")?.after_tokens, 30000);
  } finally {
    f.db.close();
  }
});
test("failed compaction does not repeat automatically; explicit manual retry works", async () => {
  const f = setup({ noReduction: true });
  try {
    await f.manager.enqueue("t", false, true);
    await f.manager.step();
    assert.equal(f.manager.status("t")?.status, "failed");
    await assert.rejects(f.manager.enqueue("t", false, true));
    assert.equal(f.calls(), 1);
    await f.manager.enqueue("t", true, false);
    assert.equal(f.manager.status("t")?.status, "queued");
  } finally {
    f.db.close();
  }
});
test("subscription caps and disabled automation prevent paid compaction", async () => {
  for (const opts of [{ blocked: true }, { enabled: false }]) {
    const f = setup(opts);
    try {
      if (opts.blocked)
        await assert.rejects(f.manager.enqueue("t", false, true), /Quota/);
      else {
        await f.manager.enqueue("t", false, true);
        await f.manager.step();
      }
      assert.equal(f.calls(), 0);
    } finally {
      f.db.close();
    }
  }
});
test("Codex goals retain their budget and paused goals remain paused", async () => {
  for (const goal of ["active", "paused"]) {
    const f = setup({ provider: "codex", goal });
    try {
      await f.manager.enqueue("t", true, true);
      await f.manager.step();
      assert.equal(f.sent.length, goal === "active" ? 1 : 0);
      if (goal === "active")
        assert.equal(f.sent[0].input[0].text, "/goal resume");
    } finally {
      f.db.close();
    }
  }
});
test("restart marks interrupted work failed without silently paying for another summary", async () => {
  const f = setup();
  try {
    await f.manager.enqueue("t", true, true);
    f.db.prepare("UPDATE compactions SET status='running'").run();
    const m = new Compactions(f.db, f.threads, f.active, f.options);
    assert.equal(m.status("t")?.status, "failed");
    await m.step();
    assert.equal(f.calls(), 0);
  } finally {
    f.db.close();
  }
});
