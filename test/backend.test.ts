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
