import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { defaults, decide, modelFamily, validatePolicy } from "../domain";
import { limitProgress } from "../progress";
import { readQuota } from "../quota";
const require = createRequire(import.meta.url);
const { run } = require("../hook.cjs");
const later = new Date(Date.now() + 3600000).toISOString();
const quota = {
  checkedAt: Date.now(),
  status: "ok",
  windows: [
    { name: "Неделя", percent: 50, resetsAt: later },
    { name: "Неделя · Fable", percent: 97, resetsAt: later, model: "fable" },
  ],
};
test("model families normalize ids and labels", () => {
  assert.equal(modelFamily("claude-fable-5-2"), "fable");
  assert.equal(modelFamily("Opus 5.5"), "opus");
  assert.equal(modelFamily(null), null);
});
test("model windows use their own thresholds and only stop that model", () => {
  const fable = decide(defaults, null, 0, 0, quota, Date.now(), {
    model: "fable",
  });
  assert.equal(fable.level, "stop");
  assert.deepEqual(
    fable.quotaStops?.map((q) => q.key),
    ["Неделя · Fable"],
  );
  assert.equal(
    decide(defaults, null, 0, 0, quota, Date.now(), { model: "opus" }).level,
    "ok",
  );
  // Unknown models must not be blocked by another model family.
  assert.equal(decide(defaults, null, 0, 0, quota).level, "ok");
  // Separate threshold: raising only the model stop lets Fable run.
  assert.equal(
    decide({ ...defaults, modelQuotaStop: 98 }, null, 0, 0, quota, Date.now(), {
      model: "fable",
    }).level,
    "warn",
  );
  // The general threshold does not apply to the model window.
  assert.equal(
    decide(
      { ...defaults, quotaStop: 40, quotaWarn: 0 },
      null,
      0,
      0,
      quota,
      Date.now(),
      {
        model: "opus",
      },
    ).level,
    "stop",
  );
  assert.throws(() =>
    validatePolicy({ ...defaults, modelQuotaWarn: 96, modelQuotaStop: 95 }),
  );
  const progress = limitProgress(defaults, null, 0, 0, quota, Date.now(), {
    model: "opus",
  });
  assert.deepEqual(
    progress.map((l) => l.id),
    ["quota:Неделя"],
  );
});
test("ignored windows downgrade to a warning until reset", () => {
  const d = decide(defaults, null, 0, 0, quota, Date.now(), {
    model: "fable",
    ignored: ["Неделя · Fable"],
  });
  assert.equal(d.level, "warn");
  assert.equal(d.quotaStops, undefined);
  // Other stops still apply.
  assert.equal(
    decide(defaults, 200000, 0, 0, quota, Date.now(), {
      model: "fable",
      ignored: ["Неделя · Fable"],
    }).level,
    "stop",
  );
});
test("hook applies model windows by transcript model and honours ignored sessions", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-model-hook-"));
  try {
    const file = join(root, "log.jsonl");
    const line = (model: string) =>
      JSON.stringify({
        type: "assistant",
        message: { id: "m", model, usage: { input_tokens: 10 } },
      }) + "\n";
    const policy = {
      enabled: true,
      enforce: true,
      updatedAt: Date.now(),
      transcriptRoot: root,
      contextStop: 0,
      stopReasons: [],
      quotaStops: [
        { key: "Неделя · Fable", model: "fable", reason: "Fable 97%" },
      ],
      ignoredSessions: { s2: ["Неделя · Fable"] },
      sessionCallsStop: 0,
    };
    const input = (session: string) => ({
      transcript_path: file,
      hook_event_name: "PostToolUse",
      session_id: session,
    });
    await writeFile(file, line("claude-fable-5-2"));
    assert.equal(run(input("s1"), policy).continue, false);
    assert.equal(run(input("s2"), policy), null);
    await writeFile(file, line("claude-opus-5-5"));
    assert.equal(run(input("s1"), policy), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("Claude usage API model windows are tagged with their model", async () => {
  const root = await mkdtemp(join(tmpdir(), "limiter-model-quota-"));
  const old = globalThis.fetch;
  try {
    const file = join(root, "credentials.json");
    await writeFile(
      file,
      JSON.stringify({ claudeAiOauth: { accessToken: "test-only" } }),
    );
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          seven_day: { utilization: 10, resets_at: later },
          seven_day_fable: { utilization: 90, resets_at: later },
          seven_day_oauth_apps: { utilization: 5 },
        }),
        { status: 200 },
      );
    const r = await readQuota(file);
    const fable = r.windows.find((w) => w.model === "fable");
    assert.equal(fable?.name, "Неделя · Fable");
    assert.equal(fable?.percent, 90);
    assert.equal(r.windows.find((w) => w.name === "Неделя")?.model, null);
    assert.equal(
      r.windows.find((w) => w.name === "seven_day_oauth_apps")?.model,
      null,
    );
  } finally {
    globalThis.fetch = old;
    await rm(root, { recursive: true, force: true });
  }
});

test("a thread stopped by a model window can ignore it until reset", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { readFile } = await import("node:fs/promises");
  const {
    createFakePluginHost,
    makeMessageDispatchHookContext,
    makeThreadResponse,
  } = await import("@get-bb/plugin-sdk/testing");
  const { createPlugin } = await import("../server");
  const home = await mkdtemp(join(tmpdir(), "limiter-ignore-"));
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    sdk: {
      threads: {
        get: async ({ threadId }: any) =>
          makeThreadResponse({ id: threadId, providerId: "claude-code" }),
        context: async () => ({ usage: { usedTokens: 1000 } }),
        listRunning: async () => [],
        defaultExecutionOptions: async () => ({
          model: "claude-fable-5-2",
          permissionMode: "auto",
          reasoningLevel: "high",
          serviceTier: "default",
          source: "client/turn/start",
        }),
      },
      plugins: { callRpc: async () => ({ ok: true, channels: [] }) },
    },
  });
  try {
    await createPlugin(bb, {
      home,
      skipHookInstall: true,
      readQuota: async () => ({ ...quota, checkedAt: Date.now() }),
    });
    await harness.behavior.callRpc("refresh", null);
    const hook = harness.registrations.hooks["message.dispatch"];
    const send = (id: string, model: string) =>
      hook(
        makeMessageDispatchHookContext({
          thread: { id, providerId: "claude-code" },
          requestedExecution: { providerId: "claude-code", model },
        }),
      );
    assert.equal((await send("thr_a", "claude-fable-5-2")).action, "reject");
    assert.equal((await send("thr_a", "claude-opus-5-5")).action, "proceed");
    const progress = (await harness.behavior.callRpc("threadProgress", {
      threadId: "thr_a",
    })) as any;
    // The selected Fable model is resolved by BB even before usage logs exist.
    assert.equal(progress.ignorable[0].key, "Неделя · Fable");
    const r = (await harness.behavior.callRpc("ignoreQuota", {
      threadId: "thr_a",
      ignore: true,
    })) as any;
    assert.equal(r.until, Date.parse(later));
    assert.equal((await send("thr_a", "claude-fable-5-2")).action, "proceed");
    // Other threads stay stopped.
    assert.equal((await send("thr_b", "claude-fable-5-2")).action, "reject");
    const policy = JSON.parse(
      await readFile(
        join(home, ".local/share/bb-token-limiter/policy.json"),
        "utf8",
      ),
    );
    assert.equal(policy.quotaStops[0].model, "fable");
    assert.ok(!policy.stopReasons.length);
    await harness.behavior.callRpc("ignoreQuota", {
      threadId: "thr_a",
      ignore: false,
    });
    assert.equal((await send("thr_a", "claude-fable-5-2")).action, "reject");
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});
