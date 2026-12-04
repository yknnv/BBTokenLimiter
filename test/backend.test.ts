import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  makeThreadResponse,
  experimental_scanPublicSdkOnly,
} from "@get-bb/plugin-sdk/testing";
import { createPlugin } from "../server";

test("public SDK only", async () => {
  const result = await experimental_scanPublicSdkOnly(process.cwd(), {
    allow: [
      /^react$/,
      /^better-sqlite3$/,
      /^jsdom$/,
      /^@testing-library\//,
      /^@get-bb\/plugin-sdk\/testing\/app$/,
    ],
  });
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.privateDependencies, []);
});
test("dispatch blocks over-limit Claude, lets other providers and observation-only through", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-backend-"));
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    sdk: {
      threads: {
        context: async () => ({
          usage: {
            usedTokens: 150000,
            modelContextWindow: 1000000,
            estimated: true,
          },
        }),
      },
    },
  });
  try {
    await createPlugin(bb, { home, skipHookInstall: true });
    const ctx = makeMessageDispatchHookContext({
      thread: { id: "thr_test", providerId: "claude-code" },
      requestedExecution: { providerId: "claude-code" },
    });
    const hook = harness.registrations.hooks["message.dispatch"];
    assert.ok(hook);
    const result = await hook(ctx);
    assert.equal(result.action, "reject");
    await harness.behavior.setSettings({ codexEnforce: true });
    assert.equal(
      (
        await hook(
          makeMessageDispatchHookContext({
            thread: { providerId: "codex" },
            requestedExecution: { providerId: "codex" },
          }),
        )
      ).action,
      "reject",
    );
    await harness.behavior.setSettings({ codexEnforce: false });
    await harness.behavior.setSettings({ enforce: false });
    assert.equal((await hook(ctx)).action, "proceed");
    await harness.behavior.setSettings({ enforce: true });
    assert.equal(
      (
        await hook(
          makeMessageDispatchHookContext({
            thread: { providerId: "codex" },
            requestedExecution: { providerId: "codex" },
          }),
        )
      ).action,
      "proceed",
    );
    assert.equal(
      (
        await hook(
          makeMessageDispatchHookContext({
            thread: { providerId: "claude-code" },
            requestedExecution: { providerId: "codex" },
          }),
        )
      ).action,
      "proceed",
    );
    assert.equal(
      (
        await hook(
          makeMessageDispatchHookContext({
            thread: { providerId: "codex" },
            requestedExecution: { providerId: "claude-code" },
          }),
        )
      ).action,
      "reject",
    );
    assert.equal(
      (await hook({ ...ctx, input: { ...ctx.input, text: "/compact" } }))
        .action,
      "proceed",
    );
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});
test("active Claude run is stopped via SDK and a confirmed stop is recorded", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-running-"));
  await mkdir(join(home, ".claude/projects"), { recursive: true });
  let stopped = false;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    sdk: {
      threads: {
        listRunning: async () =>
          stopped ? [] : [{ id: "thr_test", hostId: null }],
        get: async () =>
          makeThreadResponse({ id: "thr_test", providerId: "claude-code" }),
        context: async () => ({
          usage: {
            usedTokens: 150000,
            modelContextWindow: 1000000,
            estimated: true,
          },
        }),
        stop: async () => {
          stopped = true;
          return { ok: true };
        },
      },
      plugins: { callRpc: async () => ({ ok: true, channels: [] }) },
    },
  });
  try {
    await createPlugin(bb, {
      home,
      skipHookInstall: true,
      readQuota: async () => ({
        checkedAt: Date.now(),
        status: "unavailable",
        windows: [],
      }),
    });
    const service = harness.behavior.runService("meter");
    try {
      const start = Date.now();
      while (!stopped && Date.now() - start < 2000)
        await new Promise((r) => setTimeout(r, 10));
      assert.equal(stopped, true);
    } finally {
      service.controller.abort();
      await service.done;
    }
    const report = (await harness.behavior.callRpc("dashboard", null)) as any;
    assert.ok(report.journal.some((r: any) => r.level === "stopped"));
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("an acknowledged stop request is not reported as confirmed while the thread is stopping", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-pending-stop-"));
  await mkdir(join(home, ".claude/projects"), { recursive: true });
  let requested = false;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    sdk: {
      threads: {
        listRunning: async () => [{ id: "thr_pending", hostId: null }],
        get: async () =>
          makeThreadResponse({
            id: "thr_pending",
            providerId: "claude-code",
            status: requested ? "stopping" : "active",
          }),
        context: async () => ({
          usage: {
            usedTokens: 150000,
            modelContextWindow: 1000000,
            estimated: true,
          },
        }),
        stop: async () => {
          requested = true;
          return { ok: true };
        },
      },
      plugins: { callRpc: async () => ({ ok: true, channels: [] }) },
    },
  });
  try {
    await createPlugin(bb, {
      home,
      skipHookInstall: true,
      readQuota: async () => ({
        checkedAt: Date.now(),
        status: "unavailable",
        windows: [],
      }),
    });
    const service = harness.behavior.runService("meter");
    try {
      const started = Date.now();
      while (!requested && Date.now() - started < 2000)
        await new Promise((r) => setTimeout(r, 10));
      assert.equal(requested, true);
    } finally {
      service.controller.abort();
      await service.done;
    }
    const report = (await harness.behavior.callRpc("dashboard", null)) as any;
    assert.ok(report.journal.some((r: any) => r.level === "stop-requested"));
    assert.ok(!report.journal.some((r: any) => r.level === "stopped"));
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("Codex never stops one account using a different available account quota", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-routing-"));
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    settings: { codexEnforce: true, contextWarn: 0, contextStop: 0 },
    sdk: {
      threads: {
        context: async () => ({ usage: { usedTokens: 0 } }),
        listRunning: async () => [],
      },
      plugins: {
        experimental_discoverRpc: async () => [{ pluginId: "provider-codex" }],
        callRpc: async (a: any) => {
          if (a.method.endsWith("listResources"))
            return {
              resources: ["one", "two"].map((id) => ({
                id,
                providerId: "codex",
                label: id,
                scope: { kind: "host" },
              })),
            };
          if (a.method.endsWith("getResource"))
            return {
              observedAt: Date.now(),
              usage: {
                status: a.input.resourceId === "one" ? "ok" : "expired",
                windows:
                  a.input.resourceId === "one"
                    ? [
                        {
                          id: "five",
                          kind: "five-hour",
                          label: "5-hour",
                          usedPercent: 100,
                          resetsAt: null,
                        },
                      ]
                    : [],
              },
            };
          return { ok: true, channels: [] };
        },
      },
    },
  });
  try {
    await createPlugin(bb, { home, skipHookInstall: true });
    await harness.behavior.callRpc("refresh", null);
    const hook = harness.registrations.hooks["message.dispatch"];
    const result = await hook(
      makeMessageDispatchHookContext({
        thread: { id: "thr_codex", providerId: "codex" },
        requestedExecution: { providerId: "codex" },
      }),
    );
    assert.equal(result.action, "proceed");
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("automatic context continuation transfers the pending task once and never bypasses quota stops", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-continue-"));
  let spawned = 0,
    quotaPercent = 0;
  let spawnedArgs: any;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    settings: { autoContinue: true, language: "ru" },
    sdk: {
      threads: {
        get: async ({ threadId }: any) =>
          makeThreadResponse({
            id: threadId,
            providerId: "claude-code",
            projectId: "p",
            environmentId: "env_live",
            parentThreadId: "thr_parent",
            status: "idle",
          }),
        context: async () => ({
          usage: {
            usedTokens: 100269,
            snapshot: {
              providerSessionId: "session",
              capturedAt: new Date().toISOString(),
            },
          },
        }),
        listRunning: async () => [],
        events: { list: async () => [] },
        experimental_headState: async () => ({ pendingTodos: null }),
        spawn: async (args: any) => {
          spawnedArgs = args;
          spawned++;
          return makeThreadResponse({
            id: "thr_continued",
            providerId: "claude-code",
          });
        },
      },
    },
  });
  try {
    await createPlugin(bb, {
      home,
      skipHookInstall: true,
      readQuota: async () => ({
        checkedAt: Date.now(),
        status: "ok",
        windows: [{ name: "Fable", percent: quotaPercent, resetsAt: null }],
      }),
    });
    const hook = harness.registrations.hooks["message.dispatch"];
    const ctx = makeMessageDispatchHookContext({
      thread: { id: "thr_original", providerId: "claude-code" },
      input: {
        text: "Finish the feature with the requested changes",
        blocks: [
          {
            type: "text",
            text: "Finish the feature with the requested changes",
            mentions: [],
          },
        ],
      },
      requestedExecution: {
        providerId: "claude-code",
        model: "claude-fable-5-2",
        permissionMode: "accept-edits",
      },
    });
    const first = await hook(ctx);
    assert.equal(first.action, "reject");
    assert.match((first as any).message, /@thread:thr_continued/);
    await hook(ctx);
    assert.equal(spawned, 1);
    const args = spawnedArgs;
    assert.equal(args.parentThreadId, "thr_parent");
    assert.equal(args.permissionMode, "accept-edits");
    assert.equal(args.model, "claude-fable-5-2");
    assert.equal(args.sourceThreadId, undefined);
    assert.ok(
      args.input.some(
        (b: any) => b.text === "Finish the feature with the requested changes",
      ),
    );
    quotaPercent = 100;
    await harness.behavior.callRpc("refresh", null);
    const other = { ...ctx, thread: { ...ctx.thread, id: "thr_other" } };
    const blocked = await hook(other);
    assert.equal(blocked.action, "reject");
    assert.equal(spawned, 1);
    assert.match((blocked as any).message, /другие лимиты/);
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("details filters apply consistently to totals, charts, sessions, models and threads", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-details-"));
  const { bb, harness } = createFakePluginHost({ pluginId: "token-limiter" });
  try {
    await createPlugin(bb, { home, skipHookInstall: true });
    const db = bb.storage.database();
    db.prepare(
      "INSERT INTO calls(id,session,agent,timestamp,model,project,native,input,write,read,output,provider,account_id) VALUES(?,?,?,?,?,?,0,0,0,0,?,?,NULL)",
    ).run(
      "c-one",
      "session-one",
      "",
      Date.now(),
      "claude-test",
      "p",
      10,
      "claude-code",
    );
    db.prepare(
      "INSERT INTO calls(id,session,agent,timestamp,model,project,native,input,write,read,output,provider,account_id) VALUES(?,?,?,?,?,?,0,0,0,0,?,?,NULL)",
    ).run(
      "c-two",
      "session-two",
      "",
      Date.now(),
      "codex-test",
      "p",
      20,
      "codex",
    );
    db.exec(
      "INSERT INTO thread_index(id,title,project,parent,status,provider,archived,indexed_at,identity_seq) VALUES('thr_one','One','p',NULL,'idle','claude-code',0,0,0),('thr_two','Two','p',NULL,'idle','codex',0,0,0);INSERT INTO session_threads VALUES('session-one','thr_one'),('session-two','thr_two');",
    );
    const d = (await harness.behavior.callRpc("details", {
      threadId: "thr_one",
      accountId: "unknown",
      provider: null,
      includeUnattributed: false,
    })) as any;
    assert.equal(d.daily.output, 10);
    assert.equal(d.all.calls, 1);
    assert.equal(d.history.length, 1);
    assert.equal(d.models[0].model, "claude-test");
    assert.equal(d.sessions.length, 1);
    assert.equal(d.sessions[0].threadId, "thr_one");
    assert.equal(d.threadStats.rows.length, 1);
    assert.equal(d.providers.length, 1);
    assert.equal(d.filterOptions.threads.length, 2);
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("native Claude context stop requests a continuation after the source has stopped", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-native-continue-"));
  let spawned = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    settings: { autoContinue: true },
    sdk: {
      threads: {
        get: async () =>
          makeThreadResponse({
            id: "thr_source",
            providerId: "claude-code",
            projectId: "p",
            status: "idle",
          }),
        listRunning: async () => [],
        context: async () => ({ usage: { usedTokens: 100269 } }),
        defaultExecutionOptions: async () => ({
          model: "test-model",
          permissionMode: "accept-edits",
          reasoningLevel: "high",
          serviceTier: "default",
        }),
        experimental_headState: async () => ({ pendingTodos: null }),
        events: {
          list: async () => [
            {
              type: "client/turn/start",
              data: {
                initiator: "user",
                request: {
                  params: {
                    input: [
                      {
                        type: "text",
                        text: "Continue implementing the requested application feature",
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
        spawn: async () => {
          spawned++;
          return makeThreadResponse({
            id: "thr_next",
            providerId: "claude-code",
          });
        },
      },
    },
  });
  try {
    await createPlugin(bb, {
      home,
      skipHookInstall: true,
      readQuota: async () => ({ checkedAt: 0, status: "unknown", windows: [] }),
    });
    bb.storage
      .database()
      .prepare("INSERT INTO session_threads VALUES(?,?)")
      .run("session-native", "thr_source");
    const folder = join(
      home,
      ".local/share/bb-token-limiter/continuation-requests",
    );
    await mkdir(folder, { recursive: true });
    await (
      await import("node:fs/promises")
    ).writeFile(
      join(folder, "session-native.json"),
      JSON.stringify({ session: "session-native", createdAt: Date.now() }),
    );
    await harness.behavior.callRpc("refresh", null);
    assert.equal(spawned, 1);
    const report = (await harness.behavior.callRpc("threadProgress", {
      threadId: "thr_source",
    })) as any;
    assert.equal(report.continuation.target, "thr_next");
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("a delayed stop keeps the continuation request until the source is idle", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-delayed-"));
  let idle = false,
    spawned = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    settings: { autoContinue: true, language: "ru" },
    sdk: {
      threads: {
        get: async () =>
          makeThreadResponse({
            id: "thr_source",
            providerId: "claude-code",
            projectId: "p",
            status: idle ? "idle" : "stopping",
          }),
        stop: async () => ({ ok: true }),
        context: async () => ({ usage: { usedTokens: 100269 } }),
        listRunning: async () => [],
        experimental_headState: async () => ({ pendingTodos: null }),
        events: { list: async () => [] },
        spawn: async () => {
          spawned++;
          return makeThreadResponse({
            id: "thr_next",
            providerId: "claude-code",
          });
        },
      },
    },
  });
  try {
    await createPlugin(bb, {
      home,
      skipHookInstall: true,
      readQuota: async () => ({ checkedAt: 0, status: "unknown", windows: [] }),
    });
    const ctx = makeMessageDispatchHookContext({
      thread: { id: "thr_source", providerId: "claude-code" },
      input: {
        text: "Continue implementing the requested feature",
        blocks: [
          {
            type: "text",
            text: "Continue implementing the requested feature",
            mentions: [],
          },
        ],
      },
      requestedExecution: { providerId: "claude-code", model: "test-model" },
    });
    const first = await harness.registrations.hooks["message.dispatch"](ctx);
    assert.equal(first.action, "reject");
    assert.equal(spawned, 0);
    idle = true;
    await harness.behavior.callRpc("refresh", null);
    assert.equal(spawned, 1);
    const report = (await harness.behavior.callRpc("threadProgress", {
      threadId: "thr_source",
    })) as any;
    assert.equal(report.continuation.target, "thr_next");
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("automatic compaction queues the original dispatch, deduplicates and cannot bypass subscription stops", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-compact-"));
  let percent = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    settings: { autoCompact: true },
    sdk: {
      threads: {
        listRunning: async () => [],
        get: async ({ threadId }: any) =>
          makeThreadResponse({
            id: threadId,
            providerId: "claude-code",
            status: "idle",
          }),
        context: async () => ({ usage: { usedTokens: 150000 } }),
      },
      plugins: {
        experimental_discoverRpc: async () => [{ pluginId: "claude-code" }],
        callRpc: async (a: any) =>
          a.method.endsWith("listResources")
            ? {
                resources: [
                  {
                    id: "only",
                    providerId: "claude-code",
                    label: "test",
                    scope: { kind: "host" },
                  },
                ],
              }
            : a.method.endsWith("getResource")
              ? {
                  observedAt: Date.now(),
                  usage: {
                    status: "ok",
                    windows: [
                      {
                        id: "five",
                        kind: "five-hour",
                        label: "5-hour",
                        usedPercent: percent,
                        resetsAt: null,
                      },
                    ],
                  },
                }
              : { ok: true, channels: [] },
      },
    },
  });
  try {
    await createPlugin(bb, { home, skipHookInstall: true });
    await harness.behavior.callRpc("refresh", null);
    const hook = harness.registrations.hooks["message.dispatch"];
    const ctx = makeMessageDispatchHookContext({
      thread: { id: "thr_compact", providerId: "claude-code" },
      requestedExecution: { providerId: "claude-code" },
    });
    assert.equal((await hook(ctx)).action, "wait");
    assert.equal((await hook(ctx)).action, "wait");
    assert.equal(
      (
        await harness.behavior.callRpc("threadProgress", {
          threadId: "thr_compact",
        })
      ).compaction.status,
      "queued",
    );
    percent = 100;
    await harness.behavior.callRpc("refresh", null);
    const blocked = await hook(
      makeMessageDispatchHookContext({
        thread: { id: "thr_other", providerId: "claude-code" },
        requestedExecution: { providerId: "claude-code" },
      }),
    );
    assert.equal(blocked.action, "reject");
    assert.match(blocked.message, /subscription|подписк/i);
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});

test("model quota gates dispatch and stops only matching active threads; common caps still block every model", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-fable-"));
  const stopped: string[] = [];
  let globalPercent = 10;
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    sdk: {
      threads: {
        get: async ({ threadId }: any) =>
          makeThreadResponse({
            id: threadId,
            providerId: "claude-code",
            status: stopped.includes(threadId) ? "idle" : "active",
          }),
        listRunning: async () =>
          ["thr_fable", "thr_opus"].map((id) => ({ id, hostId: null })),
        defaultExecutionOptions: async ({ threadId }: any) => ({
          model:
            threadId === "thr_fable" ? "claude-fable-5-2" : "claude-opus-5-5",
          permissionMode: "auto",
          reasoningLevel: "high",
          serviceTier: "default",
          source: "client/turn/start",
        }),
        context: async () => ({ usage: { usedTokens: 1000 } }),
        stop: async ({ threadId }: any) => {
          stopped.push(threadId);
          return { ok: true };
        },
      },
      plugins: {
        experimental_discoverRpc: async () => [{ pluginId: "claude-code" }],
        callRpc: async (a: any) =>
          a.method.endsWith("listResources")
            ? {
                resources: [
                  {
                    id: "only",
                    providerId: "claude-code",
                    label: "test",
                    scope: { kind: "host" },
                  },
                ],
              }
            : a.method.endsWith("getResource")
              ? {
                  observedAt: Date.now(),
                  usage: {
                    status: "ok",
                    windows: [
                      {
                        id: "five",
                        kind: "five-hour",
                        label: "5-hour",
                        usedPercent: globalPercent,
                        resetsAt: null,
                      },
                      {
                        id: "weekly-fable",
                        kind: "weekly",
                        label: "Weekly",
                        model: "fable",
                        usedPercent: 100,
                        resetsAt: null,
                      },
                    ],
                  },
                }
              : { ok: true, channels: [] },
      },
    },
  });
  try {
    await createPlugin(bb, { home, skipHookInstall: true });
    await harness.behavior.callRpc("refresh", null);
    assert.deepEqual(stopped, ["thr_fable"]);
    const hook = harness.registrations.hooks["message.dispatch"];
    const dispatch = (model: string | null) =>
      hook(
        makeMessageDispatchHookContext({
          thread: { id: "thr_fable", providerId: "claude-code" },
          requestedExecution: { providerId: "claude-code", model },
        }),
      );
    assert.equal((await dispatch("claude-fable-5-2")).action, "reject");
    assert.equal((await dispatch("claude-opus-5-5")).action, "proceed");
    assert.equal((await dispatch("auto")).action, "proceed");
    const progress = await harness.behavior.callRpc("threadProgress", {
      threadId: "thr_opus",
    });
    assert.ok(!progress.limits.some((l: any) => l.id === "quota:Weekly"));
    const { readFile } = await import("node:fs/promises");
    const policy = JSON.parse(
      await readFile(
        join(home, ".local/share/bb-token-limiter/policy.json"),
        "utf8",
      ),
    );
    assert.deepEqual(policy.stopReasons, []);
    assert.equal(policy.modelStopReasons[0].model, "fable");
    globalPercent = 100;
    await harness.behavior.callRpc("refresh", null);
    assert.equal((await dispatch("claude-opus-5-5")).action, "reject");
    assert.ok(stopped.includes("thr_opus"));
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});
