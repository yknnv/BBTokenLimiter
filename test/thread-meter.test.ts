import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { ThreadMeter } from "../thread-meter";
test("thread statistics join historical sessions, include native agents and do not double-count bb children", async () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE calls(id TEXT PRIMARY KEY,session TEXT,agent TEXT,timestamp INTEGER,model TEXT,project TEXT,native INTEGER,input INTEGER,write INTEGER,read INTEGER,output INTEGER);
 CREATE TABLE thread_index(id TEXT PRIMARY KEY,title TEXT,project TEXT,parent TEXT,status TEXT,provider TEXT,archived INTEGER,indexed_at INTEGER,identity_seq INTEGER,context INTEGER,estimated INTEGER);
 CREATE TABLE session_threads(session TEXT PRIMARY KEY,thread TEXT);`);
    const insert = db.prepare(
      "INSERT INTO calls VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    );
    insert.run(
      "a",
      "s-old",
      "",
      Date.now() - 172800000,
      "claude-test",
      "project",
      0,
      1,
      2,
      3,
      10,
    );
    insert.run(
      "b",
      "s-new",
      "agent",
      Date.now(),
      "claude-test",
      "project",
      1,
      1,
      2,
      3,
      20,
    );
    insert.run(
      "c",
      "s-child",
      "",
      Date.now(),
      "claude-test",
      "project",
      0,
      1,
      2,
      3,
      30,
    );
    insert.run(
      "d",
      "unmapped",
      "",
      Date.now(),
      "claude-test",
      "project",
      0,
      1,
      2,
      3,
      40,
    );
    const context = (session: string) => ({
      usage: {
        usedTokens: 42000,
        estimated: true,
        snapshot: { providerSessionId: session },
      },
    });
    const meter = new ThreadMeter(db, {
      list: async () =>
        [
          {
            id: "thr_parent",
            title: "Parent task",
            projectId: "p",
            parentThreadId: null,
            status: "idle",
            providerId: "claude-code",
            archivedAt: null,
            updatedAt: Date.now(),
          },
          {
            id: "thr_child",
            title: "Child review",
            projectId: "p",
            parentThreadId: "thr_parent",
            status: "idle",
            providerId: "claude-code",
            archivedAt: null,
            updatedAt: Date.now(),
          },
        ] as any,
      context: async ({ threadId }: any) =>
        context(threadId === "thr_parent" ? "s-new" : "s-child") as any,
      events: {
        list: async ({ threadId }: any) =>
          threadId === "thr_parent"
            ? [
                {
                  type: "thread/identity",
                  seq: 1,
                  data: { providerThreadId: "s-old" },
                },
              ]
            : [],
      } as any,
    });
    await meter.step();
    const report = meter.report() as any;
    const parent = report.rows.find((r: any) => r.id === "thr_parent"),
      child = report.rows.find((r: any) => r.id === "thr_child");
    assert.equal(parent.calls, 2);
    assert.equal(parent.dayCalls, 1);
    assert.equal(parent.output, 30);
    assert.equal(parent.nativeCalls, 1);
    assert.equal(child.calls, 1);
    assert.equal(child.parent, "thr_parent");
    assert.equal(child.output, 30);
    assert.equal(parent.context, 42000);
    assert.equal(parent.estimated, 1);
    assert.equal(report.unmapped.calls, 1);
    assert.equal(
      report.rows.reduce((n: number, r: any) => n + r.calls, 0) +
        report.unmapped.calls,
      4,
    );
  } finally {
    db.close();
  }
});
