import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import Database from "better-sqlite3";
import { defaults, decide, usageRecord, validatePolicy } from "../domain";
import { Collector } from "../collector";
import { readQuota, advanceQuotaCache } from "../quota";
const require = createRequire(import.meta.url);
const { run, contextFromTail } = require("../hook.cjs");
const quota = {
  checkedAt: Date.now(),
  status: "ok",
  windows: [
    {
      name: "5 часов",
      percent: 20,
      resetsAt: new Date(Date.now() + 3600000).toISOString(),
    },
  ],
};
const message = (id = "msg_1", output = 10) => ({
  type: "assistant",
  timestamp: new Date().toISOString(),
  sessionId: "s1",
  message: {
    id,
    model: "claude-test",
    usage: {
      input_tokens: 2,
      cache_creation_input_tokens: 100,
      cache_read_input_tokens: 900,
      output_tokens: output,
    },
  },
});
test("context warning, stop and disabled thresholds", () => {
  assert.equal(decide(defaults, 81000, 0, 0, quota).level, "warn");
  assert.equal(decide(defaults, 100000, 0, 0, quota).level, "stop");
  assert.equal(
    decide({ ...defaults, contextWarn: 0, contextStop: 0 }, 900000, 0, 0, quota)
      .level,
    "ok",
  );
  assert.equal(
    decide({ ...defaults, enabled: false }, 900000, 0, 0, quota).level,
    "ok",
  );
});
test("unknown, stale and reset quotas never masquerade as a live exhausted quota", () => {
  assert.equal(
    decide(defaults, null, 0, 0, {
      checkedAt: Date.now(),
      status: "unknown",
      windows: [],
    }).level,
    "ok",
  );
  const exhausted = {
    ...quota,
    windows: [{ ...quota.windows[0], percent: 100 }],
  };
  assert.equal(decide(defaults, null, 0, 0, exhausted).level, "stop");
  assert.equal(
    decide(defaults, null, 0, 0, {
      ...exhausted,
      checkedAt: Date.now() - 301000,
    }).level,
    "ok",
  );
  assert.equal(
    decide(defaults, null, 0, 0, {
      ...exhausted,
      windows: [
        {
          ...exhausted.windows[0],
          resetsAt: new Date(Date.now() - 1000).toISOString(),
        },
      ],
    }).level,
    "ok",
  );
});
test("rolling token and request budgets are independent of context", () => {
  assert.equal(
    decide({ ...defaults, dailyStop: 500 }, null, 500, 0, quota).level,
    "stop",
  );
  assert.equal(
    decide({ ...defaults, sessionCallsStop: 10 }, null, 0, 10, quota).level,
    "stop",
  );
});
test("reject contradictory, negative, fractional and nonfinite policies", () => {
  for (const p of [
    { ...defaults, contextWarn: 100000, contextStop: 80000 },
    { ...defaults, quotaStop: 101 },
    { ...defaults, dailyStop: -1 },
    { ...defaults, contextStop: 1.5 },
    { ...defaults, dailyStop: NaN },
  ])
    assert.throws(() => validatePolicy(p));
});
test("synthetic errors are not model usage", () => {
  assert.equal(
    usageRecord({
      ...message(),
      message: { ...message().message, model: "<synthetic>" },
    }),
    null,
  );
  assert.equal(usageRecord({ type: "user", message: message().message }), null);
});
test("collector deduplicates snapshots, cloned logs and retains partial rows and native agents", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-test-"));
  const db = new Database(":memory:");
  try {
    db.exec(
      "CREATE TABLE calls(id TEXT PRIMARY KEY,session TEXT,agent TEXT,timestamp INTEGER,model TEXT,project TEXT,native INTEGER,input INTEGER,write INTEGER,read INTEGER,output INTEGER);CREATE TABLE cursors(path TEXT PRIMARY KEY,inode INTEGER,offset INTEGER,skipping INTEGER DEFAULT 0)",
    );
    const text =
      JSON.stringify(message()) +
      "\n" +
      JSON.stringify(message("msg_1", 30)) +
      "\n";
    await writeFile(join(root, "a.jsonl"), text);
    await writeFile(join(root, "clone.jsonl"), text);
    const partial = JSON.stringify({
      ...message("child"),
      isSidechain: true,
      agentId: "a1",
    });
    await mkdir(join(root, "subagents"));
    await writeFile(join(root, "subagents/agent.jsonl"), partial.slice(0, 40));
    db.exec(
      "CREATE TABLE scan_issues(path TEXT PRIMARY KEY,reason TEXT NOT NULL)",
    );
    const scanner = new Collector(db, root);
    await scanner.scan();
    assert.equal(
      (db.prepare("select count(*) n from calls").get() as any).n,
      1,
    );
    assert.equal(
      (db.prepare("select output from calls").get() as any).output,
      30,
    );
    await writeFile(join(root, "subagents/agent.jsonl"), partial + "\n");
    await scanner.scan();
    assert.equal(
      (db.prepare("select count(*) n from calls").get() as any).n,
      2,
    );
    assert.equal(
      (db.prepare("select native from calls where id=?").get("child") as any)
        .native,
      1,
    );
    await scanner.scan();
    assert.equal(
      (db.prepare("select count(*) n from calls").get() as any).n,
      2,
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("hook stops both user sends and internal tool loop, but observe-only stays passive", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-hook-"));
  try {
    const file = join(root, "log.jsonl");
    const m = message();
    m.message.usage.cache_read_input_tokens = 150000;
    await writeFile(file, JSON.stringify(m) + "\n");
    const policy = {
      enabled: true,
      enforce: true,
      updatedAt: Date.now(),
      transcriptRoot: root,
      contextStop: 100000,
      stopReasons: [],
      sessionCallsStop: 0,
    };
    assert.equal(
      run(
        { transcript_path: file, hook_event_name: "UserPromptSubmit" },
        policy,
      ).decision,
      "block",
    );
    assert.equal(
      run({ transcript_path: file, hook_event_name: "PostToolUse" }, policy)
        .continue,
      false,
    );
    assert.equal(
      run(
        { transcript_path: file, hook_event_name: "PostToolUse" },
        { ...policy, enforce: false },
      ),
      null,
    );
    assert.equal(
      run(
        { transcript_path: file, hook_event_name: "PostToolUse" },
        { ...policy, enabled: false },
      ),
      null,
    );
    assert.equal(
      run(
        {
          transcript_path: file,
          hook_event_name: "UserPromptSubmit",
          prompt: "/compact",
        },
        policy,
      ),
      null,
    );
    assert.equal(
      contextFromTail(
        JSON.stringify(m) +
          "\n" +
          JSON.stringify({ type: "system", subtype: "compact_boundary" }) +
          "\n",
      ),
      null,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("quota reads real percentages without returning credentials; failures remain unknown", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-quota-"));
  const old = globalThis.fetch;
  try {
    const file = join(root, "credentials.json");
    await writeFile(
      file,
      JSON.stringify({
        claudeAiOauth: { accessToken: "test-only-placeholder" },
      }),
    );
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          five_hour: {
            utilization: 42,
            resets_at: new Date(Date.now() + 10000).toISOString(),
          },
          seven_day: { utilization: 17 },
          extra_usage: { utilization: 99 },
        }),
        { status: 200 },
      );
    const result = await readQuota(file);
    assert.equal(result.windows[0].percent, 42);
    assert.equal(result.windows.length, 2);
    assert.ok(!JSON.stringify(result).includes("placeholder"));
    globalThis.fetch = async () => new Response("", { status: 401 });
    const unknown = await readQuota(file);
    assert.equal(unknown.windows.length, 0);
    assert.match(unknown.status, /401/);
  } finally {
    globalThis.fetch = old;
    await rm(root, { recursive: true, force: true });
  }
});
test("oversize log lines do not starve following usage records", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-oversize-"));
  const db = new Database(":memory:");
  try {
    db.exec(
      "CREATE TABLE calls(id TEXT PRIMARY KEY,session TEXT,agent TEXT,timestamp INTEGER,model TEXT,project TEXT,native INTEGER,input INTEGER,write INTEGER,read INTEGER,output INTEGER);CREATE TABLE cursors(path TEXT PRIMARY KEY,inode INTEGER,offset INTEGER,skipping INTEGER DEFAULT 0)",
    );
    await writeFile(
      join(root, "large.jsonl"),
      JSON.stringify({ type: "user", blob: "x".repeat(5 * 1024 * 1024) }) +
        "\n" +
        JSON.stringify(message("after-large")) +
        "\n",
    );
    db.exec(
      "CREATE TABLE scan_issues(path TEXT PRIMARY KEY,reason TEXT NOT NULL)",
    );
    const scanner = new Collector(db, root);
    await scanner.scan();
    await scanner.scan();
    assert.equal(
      (db.prepare("select count(*) n from calls").get() as any).n,
      1,
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("quota cache preserves the provider timestamp and backs off on rate limits", () => {
  const state = { source: "test", value: quota, nextAttemptAt: 0, failures: 0 };
  const failed = advanceQuotaCache(
    state,
    { checkedAt: Date.now(), status: "HTTP 429", windows: [] },
    1000,
  );
  assert.equal(failed.value.checkedAt, state.value.checkedAt);
  assert.equal(failed.value.windows[0].percent, 20);
  assert.equal(failed.nextAttemptAt, 301000);
  const recovered = advanceQuotaCache(
    failed,
    { ...quota, status: "ok" },
    400000,
  );
  assert.equal(recovered.failures, 0);
  assert.equal(recovered.nextAttemptAt, 520000);
});

test("native hooks never apply exhausted Fable quota to Opus or unknown prompt models", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-model-hook-"));
  const file = join(root, "log.jsonl");
  const policy = {
    enabled: true,
    enforce: true,
    updatedAt: Date.now(),
    transcriptRoot: root,
    contextStop: 0,
    stopReasons: [],
    quotaStops: [
      { key: "Fable", model: "fable", reason: "Fable quota exhausted" },
    ],
    sessionCallsStop: 0,
  };
  try {
    for (const model of ["claude-opus-5-5", "claude-fable-5-2"]) {
      await writeFile(
        file,
        JSON.stringify({
          type: "assistant",
          message: { model, usage: { input_tokens: 10 } },
        }) + "\n",
      );
      const input = { transcript_path: file, hook_event_name: "PostToolUse" };
      assert.equal(
        run(input, policy)?.continue === false,
        model.includes("fable"),
      );
      // A previous Fable response cannot block a new prompt switching to Opus.
      assert.equal(
        run({ ...input, hook_event_name: "UserPromptSubmit" }, policy),
        null,
      );
      assert.equal(
        run(
          { ...input, hook_event_name: "UserPromptSubmit", model: "opus" },
          policy,
        ),
        null,
      );
      assert.equal(
        run(
          { ...input, hook_event_name: "UserPromptSubmit", model: "fable" },
          policy,
        )?.decision,
        "block",
      );
      assert.equal(
        run(input, { ...policy, stopReasons: ["Account limit"] })?.continue,
        false,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
