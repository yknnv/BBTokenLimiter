import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OpenCodeCollector } from "../opencode-collector";
async function setup(v2 = true) {
  const home = await mkdtemp(join(tmpdir(), "tl-opencode-")),
    path = join(home, "opencode.db"),
    source = new Database(path),
    db = new Database(":memory:");
  db.exec(
    "CREATE TABLE calls(id TEXT PRIMARY KEY,session TEXT,agent TEXT,timestamp INTEGER,model TEXT,project TEXT,native INTEGER,input INTEGER,write INTEGER,read INTEGER,output INTEGER,provider TEXT);CREATE TABLE session_threads(session TEXT,thread TEXT);CREATE TABLE opencode_cursors(path TEXT PRIMARY KEY,inode INTEGER,updated INTEGER,id TEXT,swept INTEGER)",
  );
  source.exec(
    v2
      ? "CREATE TABLE session_v2(id TEXT PRIMARY KEY,parent_id TEXT,directory TEXT,time_created INTEGER);CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,time_created INTEGER,time_updated INTEGER,data TEXT)"
      : "CREATE TABLE session(id TEXT PRIMARY KEY,parent_id TEXT,directory TEXT,time_created INTEGER);CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT)",
  );
  const sessions = v2 ? "session_v2" : "session",
    messages = v2 ? "session_message" : "message";
  source
    .prepare(`INSERT INTO ${sessions} VALUES(?,?,?,?)`)
    .run("root", null, "/project", 100);
  const add = (id: string, session = "root", created = 200, updated = 200) => {
    const data = JSON.stringify({
      role: "assistant",
      model: { id: "m", providerID: "route" },
      modelID: "m",
      providerID: "route",
      tokens: {
        input: 10,
        output: 20,
        reasoning: 3,
        cache: { read: 50, write: 5 },
      },
      content: "PRIVATE PROMPT NEVER IMPORT",
    });
    source
      .prepare(
        `INSERT INTO ${messages} VALUES(${v2 ? "?,?,?,?,?,?" : "?,?,?,?,?"})`,
      )
      .run(
        ...(v2
          ? [id, session, "assistant", created, updated, data]
          : [id, session, created, updated, data]),
      );
  };
  const collector = new OpenCodeCollector(
    db,
    path,
    (p) => new Database(p, { readonly: true, fileMustExist: true }),
  );
  return {
    home,
    path,
    source,
    db,
    collector,
    add,
    sessions,
    messages,
    close: async () => {
      db.close();
      source.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}
test("OpenCode v2 imports usage metadata, adds separate reasoning, deduplicates and updates snapshots", async () => {
  const f = await setup();
  try {
    f.add("m1");
    let r = await f.collector.scan(undefined, true);
    assert.equal(r.status, "ok");
    assert.deepEqual(
      f.db
        .prepare("SELECT input,output,read,write,model,provider FROM calls")
        .get(),
      {
        input: 10,
        output: 23,
        read: 50,
        write: 5,
        model: "route/m",
        provider: "acp-opencode",
      },
    );
    f.source
      .prepare(
        "UPDATE session_message SET data=json_set(data,'$.tokens.output',40),time_updated=300",
      )
      .run();
    await f.collector.scan(undefined, true);
    await f.collector.scan(undefined, true);
    assert.equal(f.db.prepare("SELECT count(*) n FROM calls").get().n, 1);
    assert.equal(f.db.prepare("SELECT output FROM calls").get().output, 43);
    assert.ok(
      !JSON.stringify(f.db.prepare("SELECT * FROM calls").all()).includes(
        "PRIVATE",
      ),
    );
    assert.equal(
      f.source.prepare("SELECT count(*) n FROM session_message").get().n,
      1,
    );
  } finally {
    await f.close();
  }
});
test("OpenCode native children roll up to root; mapped BB children stay separate; copied fork history is excluded", async () => {
  const f = await setup();
  try {
    f.source
      .prepare("INSERT INTO session_v2 VALUES(?,?,?,?)")
      .run("child", "root", "/project", 100);
    f.source
      .prepare("INSERT INTO session_v2 VALUES(?,?,?,?)")
      .run("bbchild", "root", "/project", 100);
    f.source
      .prepare("INSERT INTO session_v2 VALUES(?,?,?,?)")
      .run("fork", "root", "/project", 500);
    f.db
      .prepare("INSERT INTO session_threads VALUES(?,?)")
      .run("bbchild", "thr_child");
    f.add("native", "child");
    f.add("bb", "bbchild");
    f.add("copied", "fork", 200);
    await f.collector.scan(undefined, true);
    assert.deepEqual(
      f.db
        .prepare("SELECT session,native,agent FROM calls WHERE id=?")
        .get("opencode:native"),
      { session: "root", native: 1, agent: "child" },
    );
    assert.equal(
      f.db.prepare("SELECT session FROM calls WHERE id=?").get("opencode:bb")
        .session,
      "bbchild",
    );
    assert.equal(f.db.prepare("SELECT count(*) n FROM calls").get().n, 2);
  } finally {
    await f.close();
  }
});
test("legacy SQLite snapshots do not add reasoning twice; missing database is not created", async () => {
  const f = await setup(false);
  try {
    f.add("legacy");
    await f.collector.scan(undefined, true);
    assert.equal(f.db.prepare("SELECT output FROM calls").get().output, 20);
    const absent = join(f.home, "missing.db");
    const c = new OpenCodeCollector(f.db, absent);
    assert.equal((await c.scan()).status, "not_installed");
    await assert.rejects(stat(absent));
  } finally {
    await f.close();
  }
});
test("bounded OpenCode backfill progresses without double counting", async () => {
  const f = await setup();
  try {
    f.source.transaction(() => {
      for (let i = 0; i < 700; i++) f.add("m" + i, "root", 200 + i, 200 + i);
    })();
    assert.equal((await f.collector.scan(undefined, true)).pending, true);
    assert.equal((await f.collector.scan(undefined, true)).pending, false);
    assert.equal(f.db.prepare("SELECT count(*) n FROM calls").get().n, 700);
  } finally {
    await f.close();
  }
});
