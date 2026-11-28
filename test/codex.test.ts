import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodexCollector } from "../codex-collector";
test("Codex counts cumulative deltas once, splits cache, handles partial lines and cumulative resets", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-meter-"));
  const db = new Database(":memory:");
  db.exec(
    `CREATE TABLE calls(id TEXT PRIMARY KEY,session TEXT,agent TEXT,timestamp INTEGER,model TEXT,project TEXT,native INTEGER,input INTEGER,read INTEGER,write INTEGER,output INTEGER,provider TEXT); CREATE TABLE codex_cursors(path TEXT PRIMARY KEY,inode INTEGER,offset INTEGER,state TEXT,skipping INTEGER); CREATE TABLE scan_issues(path TEXT PRIMARY KEY,reason TEXT);`,
  );
  const row = (total: number, cache: number, out: number, last = total) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-11-29T10:00:10Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: total,
            cached_input_tokens: cache,
            output_tokens: out,
            reasoning_output_tokens: out / 2,
          },
          last_token_usage: {
            input_tokens: last,
            cached_input_tokens: 0,
            output_tokens: 1,
          },
        },
      },
    });
  try {
    await mkdir(join(root, "sessions"));
    const path = join(root, "sessions", "one.jsonl");
    await writeFile(
      path,
      JSON.stringify({
        type: "session_meta",
        timestamp: "2026-11-29T10:00:00Z",
        payload: { id: "session-1", cwd: "/example" },
      }) +
        "\n" +
        JSON.stringify({
          type: "turn_context",
          payload: { model: "codex-test" },
        }) +
        "\n" +
        row(100, 40, 10) +
        "\n" +
        row(100, 40, 10) +
        "\n" +
        row(180, 80, 20) +
        "\n" +
        row(220, 90, 25).slice(0, 35),
    );
    const meter = new CodexCollector(db, root);
    await meter.scan();
    await meter.scan();
    assert.deepEqual(
      db
        .prepare(
          "SELECT count(*) calls,sum(input) input,sum(read) read,sum(output) output FROM calls",
        )
        .get(),
      { calls: 2, input: 100, read: 80, output: 20 },
    );
    await appendFile(
      path,
      row(220, 90, 25).slice(35) + "\n" + row(5, 0, 1, 5) + "\n",
    );
    await meter.scan();
    assert.deepEqual(
      db
        .prepare(
          "SELECT count(*) calls,sum(input) input,sum(read) read,sum(output) output FROM calls",
        )
        .get(),
      { calls: 4, input: 135, read: 90, output: 26 },
    );
    await writeFile(
      join(root, "sessions", "clone.jsonl"),
      await (await import("node:fs/promises")).readFile(path),
    );
    await meter.scan();
    assert.equal(
      (db.prepare("SELECT count(*) n FROM calls").get() as any).n,
      4,
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
