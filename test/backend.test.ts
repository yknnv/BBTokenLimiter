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
    allow: [/^react$/, /^better-sqlite3$/, /^jsdom$/, /^@testing-library\//],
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
