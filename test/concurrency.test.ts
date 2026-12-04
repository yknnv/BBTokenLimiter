import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createPlugin } from "../server";

test("concurrent thread limits are read and written through BB's concurrency-limit plugin", async () => {
  const home = await mkdtemp(join(tmpdir(), "limiter-concurrency-"));
  let config = {
    globalLimit: 1 as number | null,
    hostOverrides: [{ hostId: "host_a", limit: 1 }],
  };
  const calls: any[] = [];
  const view = () => ({
    ...config,
    hosts: [
      {
        id: "host_a",
        name: "a",
        status: "connected",
        availableParallelism: 4,
        automaticLimit: 4,
        effectiveLimit: config.hostOverrides[0]?.limit ?? 4,
        override: config.hostOverrides[0]?.limit ?? null,
      },
    ],
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "token-limiter",
    sdk: {
      threads: {
        listRunning: async () => [{ id: "thr_x", hostId: "host_a" }],
      },
      plugins: {
        callRpc: async (a: any) => {
          calls.push(a);
          if (a.pluginId !== "concurrency-limit")
            return { ok: true, channels: [] };
          if (a.method === "setConfiguration") config = a.input;
          return a.outputSchema.parse(view());
        },
      },
    },
  });
  try {
    await createPlugin(bb, { home, skipHookInstall: true });
    const before = (await harness.behavior.callRpc("concurrency", null)) as any;
    assert.equal(before.available, true);
    assert.equal(before.running, 1);
    assert.equal(before.configuration.globalLimit, 1);
    const after = (await harness.behavior.callRpc("setConcurrency", {
      globalLimit: 3,
      hostOverrides: [],
    })) as any;
    assert.equal(after.configuration.globalLimit, 3);
    assert.equal(after.configuration.hosts[0].effectiveLimit, 4);
    assert.ok(calls.some((c) => c.method === "setConfiguration"));
  } finally {
    await harness.lifecycle.dispose();
    await rm(home, { recursive: true, force: true });
  }
});
