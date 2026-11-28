import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
test("aggregation exports counters and actual subscription percentages, but strips secrets and chat data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "limiter-export-"));
  try {
    const source = join(dir, "source.json"),
      out = join(dir, "shared.json");
    await writeFile(
      source,
      JSON.stringify({
        instanceId: "one",
        keyLabel: "work",
        accountGroup: "shared",
        updatedAt: Date.now(),
        daily: { calls: 1, input: 2, write: 3, read: 4, output: 5 },
        quota: {
          checkedAt: Date.now(),
          windows: [{ name: "5 hours", percent: 41, resetsAt: null }],
          secret: "private-fixture",
        },
        prompt: "private-fixture",
        accessToken: "private-fixture",
      }),
    );
    await promisify(execFile)("python3", [
      "scripts/aggregate.py",
      "--output",
      out,
      source,
    ]);
    const raw = await readFile(out, "utf8"),
      data = JSON.parse(raw);
    assert.ok(!raw.includes("private-fixture"));
    assert.equal(data[0].quota.windows[0].percent, 41);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
