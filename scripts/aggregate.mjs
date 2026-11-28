#!/usr/bin/env node
// Trusted local files only: summaries contain counters, never chats or credentials.
import { readFile, writeFile, rename } from "node:fs/promises";
const args = process.argv.slice(2),
  outIndex = args.indexOf("--output");
if (outIndex < 0 || !args[outIndex + 1])
  throw new Error(
    "Usage: node scripts/aggregate.mjs --output /path/shared.json /path/a/summary.json /path/b/summary.json",
  );
const output = args[outIndex + 1];
args.splice(outIndex, 2);
if (!args.length) throw new Error("At least one summary is required");
const summaries = [];
for (const file of args) {
  try {
    const raw = await readFile(file);
    if (raw.length > 65536) throw new Error("oversize");
    const s = JSON.parse(raw.toString());
    if (
      typeof s.instanceId !== "string" ||
      typeof s.keyLabel !== "string" ||
      typeof s.accountGroup !== "string" ||
      !Number.isFinite(s.updatedAt)
    )
      throw new Error("invalid");
    const daily = {};
    for (const k of ["calls", "input", "write", "read", "output"]) {
      const v = s.daily?.[k];
      if (!Number.isSafeInteger(v) || v < 0) throw new Error("invalid metric");
      daily[k] = v;
    }
    if (summaries.some((x) => x.instanceId === s.instanceId)) continue;
    summaries.push({
      instanceId: s.instanceId,
      keyLabel: s.keyLabel.slice(0, 60),
      accountGroup: s.accountGroup.slice(0, 80),
      updatedAt: s.updatedAt,
      daily,
      quota: {
        checkedAt: Number.isFinite(s.quota?.checkedAt) ? s.quota.checkedAt : 0,
        windows: (Array.isArray(s.quota?.windows) ? s.quota.windows : [])
          .filter(
            (w) =>
              typeof w.name === "string" &&
              Number.isFinite(w.percent) &&
              w.percent >= 0 &&
              w.percent <= 100,
          )
          .slice(0, 20)
          .map((w) => ({
            name: w.name.slice(0, 80),
            percent: w.percent,
            resetsAt:
              typeof w.resetsAt === "string" && w.resetsAt.length < 80
                ? w.resetsAt
                : null,
          })),
      },
    });
  } catch {
    console.error(
      "A source summary is unavailable or invalid; it has been omitted.",
    );
    process.exitCode = 2;
  }
}
await writeFile(output + ".tmp", JSON.stringify(summaries), { mode: 0o600 });
await rename(output + ".tmp", output);
