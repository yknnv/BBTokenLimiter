import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { Continuations } from "../continuation";
const setup = () => {
  const db = new Database(":memory:");
  db.exec(
    "CREATE TABLE continuations(source TEXT PRIMARY KEY,target TEXT,root TEXT,created_at INTEGER,error TEXT)",
  );
  return db;
};
const source = {
  id: "thr_source",
  title: "Build the feature",
  projectId: "p",
  environmentId: "env_live",
  providerId: "claude-code",
  parentThreadId: "thr_parent",
  parentNotifications: "auto",
  sectionId: "section",
};
function threads(spawn: (args: any) => Promise<any>) {
  return {
    get: async () => source,
    spawn,
    defaultExecutionOptions: async () => ({
      model: "test-model",
      permissionMode: "accept-edits",
      reasoningLevel: "high",
      serviceTier: "default",
    }),
    events: {
      list: async () => [
        {
          data: {
            initiator: "system",
            request: {
              params: {
                input: [
                  { type: "text", text: "Never copy this system notice" },
                ],
              },
            },
          },
        },
        {
          data: {
            initiator: "agent",
            input: [
              {
                type: "text",
                text: "Finish the pending feature and run focused checks",
              },
            ],
          },
        },
      ],
    },
    experimental_headState: async () => ({
      pendingTodos: [{ title: "Finish patch", status: "in_progress" }],
    }),
    list: async () => [],
    experimental_listPluginMetadata: async () => ({ threads: [] }),
  } as any;
}
test("continuation uses a fresh sibling, reuses workspace and execution, carries a bounded task instead of full history", async () => {
  const db = setup();
  let args: any,
    calls = 0;
  const manager = new Continuations(
    db,
    threads(async (a) => {
      args = a;
      calls++;
      return { id: "thr_next" };
    }),
  );
  try {
    const blocks = [
      {
        type: "text" as const,
        text: "Continue with the requested correction",
        mentions: [],
      },
    ];
    assert.equal(await manager.create("thr_source", blocks), "thr_next");
    assert.equal(await manager.create("thr_source", blocks), "thr_next");
    assert.equal(calls, 1);
    assert.equal(args.parentThreadId, "thr_parent");
    assert.deepEqual(args.environment, {
      type: "reuse",
      environmentId: "env_live",
    });
    assert.equal(args.permissionMode, "accept-edits");
    assert.equal(args.model, "test-model");
    assert.equal(args.sourceThreadId, undefined);
    assert.equal(args.agentContextSeed, undefined);
    assert.equal(args.input[1], blocks[0]);
    assert.match(args.input[0].text, /Finish the pending feature/);
    assert.doesNotMatch(args.input[0].text, /Never copy this system notice/);
    assert.equal(args.pluginMetadata.continuedFrom, "thr_source");
  } finally {
    db.close();
  }
});
test("failed or concurrent creation is not retried blindly and chains are capped", async () => {
  const db = setup();
  let calls = 0;
  const manager = new Continuations(
    db,
    threads(async () => {
      calls++;
      throw new Error("uncertain network failure");
    }),
  );
  try {
    await assert.rejects(manager.create("thr_source"), /uncertain/);
    await assert.rejects(manager.create("thr_source"), /pending or failed/);
    assert.equal(calls, 1);
    db.prepare("DELETE FROM continuations").run();
    for (let i = 0; i < 3; i++)
      db.prepare("INSERT INTO continuations VALUES(?,?,?,?,NULL)").run(
        "thr_old" + i,
        "thr_target" + i,
        "thr_source",
        Date.now(),
      );
    await assert.rejects(manager.create("thr_source"), /chain limit/);
    assert.equal(calls, 1);
  } finally {
    db.close();
  }
});

test("concurrent context checks create only one continuation", async () => {
  const db = setup();
  let calls = 0;
  const manager = new Continuations(
    db,
    threads(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return { id: "thr_next" };
    }),
  );
  try {
    const results = await Promise.allSettled([
      manager.create("thr_source"),
      manager.create("thr_source"),
    ]);
    assert.equal(calls, 1);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(manager.status("thr_source")?.target, "thr_next");
  } finally {
    db.close();
  }
});
test("a budgeted Codex Goal is never silently moved into an unbudgeted thread", async () => {
  const db = setup();
  let spawned = 0;
  const api = threads(async () => {
    spawned++;
    return { id: "thr_next" };
  });
  api.get = async () => ({ ...source, providerId: "codex" });
  api.events.list = async () => [
    {
      type: "thread/goal/updated",
      data: {
        type: "thread/goal/updated",
        tokenBudget: 1000,
        tokensUsed: 500,
        status: "active",
        objective: "Finish within the user budget",
      },
    },
  ];
  const manager = new Continuations(db, api);
  try {
    await assert.rejects(manager.create("thr_source"), /Codex Goal/);
    assert.equal(spawned, 0);
    assert.equal(manager.status("thr_source"), undefined);
  } finally {
    db.close();
  }
});
