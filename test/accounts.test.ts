import { test } from "node:test";
import assert from "node:assert/strict";
import { Accounts } from "../accounts";
test("account discovery works without Agent usage, preserves separate resources and uses cached provider readings", async () => {
  const calls: any[] = [];
  const plugins = {
    experimental_discoverRpc: async () => [{ pluginId: "provider-codex" }],
    callRpc: async (args: any) => {
      calls.push(args);
      if (args.method.endsWith("listResources"))
        return {
          resources: ["one", "two"].map((id) => ({
            id,
            providerId: "codex",
            label: id,
            accountKey: null,
            scope: { kind: "host" },
          })),
        };
      return {
        observedAt: 123,
        accountKey: null,
        usage: {
          status: "ok",
          accountEmail: "same@example.com",
          planLabel: "Pro",
          windows: [
            {
              id: "five",
              kind: "five-hour",
              label: "5h",
              usedPercent: 80,
              resetsAt: null,
            },
          ],
        },
      };
    },
  };
  const accounts = new Accounts(plugins as any);
  await accounts.refresh();
  assert.equal(accounts.value.length, 2);
  assert.notEqual(accounts.value[0].id, accounts.value[1].id);
  assert.equal(accounts.value[0].observedAt, 123);
  assert.ok(
    calls
      .filter((c) => c.method.endsWith("getResource"))
      .every((c) => c.input.refresh === false),
  );
  const count = calls.length;
  await accounts.refresh();
  assert.equal(calls.length, count);
});
