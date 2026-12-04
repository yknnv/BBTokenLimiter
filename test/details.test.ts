import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { callScope, emptyFilter } from "../detail-scope";
import { limitProgress } from "../progress";
import { defaults } from "../domain";
import { windowLabel } from "../widgets";
test("Fable and model-specific windows retain their identity", () => {
  const w = {
    id: "fable",
    kind: "weekly",
    label: "Fable",
    usedPercent: 53,
    resetsAt: null,
  };
  assert.equal(windowLabel(w, "ru"), "Недельный лимит · Fable");
  assert.equal(
    windowLabel({ ...w, label: "Weekly limit" }, "en"),
    "Weekly limit",
  );
});
test("account and thread scopes intersect; unknown history never becomes the current account", () => {
  const db = new Database(":memory:");
  db.exec(
    "CREATE TABLE calls(session TEXT,provider TEXT,account_id TEXT,output INTEGER);CREATE TABLE session_threads(session TEXT,thread TEXT);INSERT INTO calls VALUES('a','claude-code','claude:one',10),('b','claude-code',NULL,20),('c','codex',NULL,30);INSERT INTO session_threads VALUES('a','thr_one'),('b','thr_two');",
  );
  const accounts = [{ id: "claude:one", provider: "claude-code" }] as any;
  const sum = (filter: any) => {
    const s = callScope({ ...emptyFilter, ...filter }, accounts);
    return (
      db
        .prepare(
          `SELECT coalesce(sum(output),0) n FROM calls c WHERE ${s.where}`,
        )
        .get(...s.args) as any
    ).n;
  };
  try {
    assert.equal(sum({}), 60);
    assert.equal(sum({ accountId: "claude:one" }), 10);
    assert.equal(
      sum({ accountId: "claude:one", includeUnattributed: true }),
      30,
    );
    assert.equal(sum({ threadId: "thr_two", accountId: "claude:one" }), 0);
    assert.equal(
      sum({
        threadId: "thr_two",
        accountId: "claude:one",
        includeUnattributed: true,
      }),
      20,
    );
    assert.equal(sum({ threadId: "unmapped" }), 30);
    assert.equal(sum({ accountId: "unknown" }), 50);
  } finally {
    db.close();
  }
});
test("thread progress uses configured thresholds, not the model window or account utilization alone", () => {
  const result = limitProgress(
    { ...defaults, quotaStop: 95 },
    100269,
    0,
    0,
    {
      checkedAt: Date.now(),
      status: "ok",
      windows: [{ name: "Fable", percent: 53, resetsAt: null }],
    },
    Date.now(),
    { model: "fable" },
  );
  assert.equal(result.find((x) => x.id === "context")?.percent, 100.269);
  assert.equal(result.find((x) => x.label === "Fable")?.limit, 95);
  assert.equal(
    limitProgress({ ...defaults, contextStop: 0 }, 200000, 0, 0, {
      checkedAt: 0,
      status: "unknown",
      windows: [],
    }).length,
    0,
  );
});
