import { test } from "node:test";
import assert from "node:assert/strict";
import { sortThreads, type ThreadSortKey } from "../thread-sort";
const rows = [
  {
    id: "a",
    title: "Zulu",
    provider: "claude-code",
    dayCalls: 9,
    calls: 2,
    dayTotal: 100,
    total: 800,
    dayOutput: 2,
    output: 40,
    context: 80000,
  },
  {
    id: "b",
    title: "Alpha",
    provider: "codex",
    dayCalls: 2,
    calls: 20,
    dayTotal: 400,
    total: 100,
    dayOutput: 20,
    output: 5,
    context: null,
  },
];
test("thread column sorting handles names, numeric values, direction and selected period without mutating input", () => {
  const first = (
    key: ThreadSortKey,
    direction: "asc" | "desc" = "desc",
    period = "day",
  ) => sortThreads(rows, { key, direction }, period, "en")[0].id;
  assert.equal(first("title", "asc"), "b");
  assert.equal(first("provider", "asc"), "a");
  assert.equal(first("calls"), "a");
  assert.equal(first("calls", "desc", "all"), "b");
  assert.equal(first("tokens"), "b");
  assert.equal(first("tokens", "desc", "all"), "a");
  assert.equal(first("output"), "b");
  assert.equal(first("output", "desc", "all"), "a");
  assert.equal(first("context", "asc"), "a");
  assert.equal(first("context", "desc"), "a");
  assert.equal(first("tokens", "asc"), "a");
  assert.deepEqual(
    rows.map((r) => r.id),
    ["a", "b"],
  );
});
