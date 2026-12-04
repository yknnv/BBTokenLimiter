import { test } from "node:test";
import assert from "node:assert/strict";
import { filterQuota, windowScope } from "../quota-scope.cjs";
import { decide, defaults } from "../domain";
const quota = {
  checkedAt: Date.now(),
  status: "ok",
  windows: [
    { id: "five_hour", name: "Current session", percent: 20, resetsAt: null },
    { id: "seven_day", name: "Weekly", percent: 30, resetsAt: null },
    { id: "seven_day_fable", name: "Weekly", percent: 100, resetsAt: null },
  ],
};
test("Fable quota applies only to Fable aliases and versions; unknown models retain general windows", () => {
  for (const model of [
    "fable",
    "claude-fable-5-2",
    "anthropic/claude-fable-5-2",
    "Fable[1m]",
  ])
    assert.equal(
      decide(defaults, null, 0, 0, filterQuota(quota, model), Date.now(), {
        model,
      }).level,
      "stop",
    );
  for (const model of [
    "opus",
    "claude-opus-5-5",
    "haiku",
    "sonnet",
    "auto",
    "",
    null,
  ])
    assert.equal(
      decide(defaults, null, 0, 0, filterQuota(quota, model), Date.now(), {
        model,
      }).level,
      "ok",
    );
  assert.equal(quota.windows.length, 3);
  assert.equal(
    windowScope({
      name: "Недельный лимит · Fable",
      percent: 100,
      resetsAt: null,
    }),
    "fable",
  );
});
test("explicit window model is retained even with a generic label; account-wide caps still stop all models", () => {
  const scoped = {
    ...quota,
    windows: [
      {
        name: "Weekly",
        model: "claude-fable-5-2",
        percent: 100,
        resetsAt: null,
      },
    ],
  };
  assert.equal(filterQuota(scoped, "opus").windows.length, 0);
  assert.equal(filterQuota(scoped, "fable").windows.length, 1);
  const global = {
    ...quota,
    windows: [
      { name: "5 hours", percent: 100, resetsAt: null },
      ...scoped.windows,
    ],
  };
  for (const m of ["fable", "opus", null])
    assert.equal(
      decide(defaults, null, 0, 0, filterQuota(global, m)).level,
      "stop",
    );
});
