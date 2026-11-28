import { readdir, stat, open } from "node:fs/promises";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { usageRecord } from "./domain";
export class Collector {
  constructor(
    private db: Database.Database,
    private root: string,
  ) {}
  async scan(signal?: AbortSignal) {
    let remaining = 12 * 1024 * 1024;
    let pending = false;
    let failed = 0;
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (signal?.aborted) return;
        const p = join(dir, entry.name);
        if (entry.isDirectory()) await walk(p);
        else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(p);
      }
    };
    try {
      await walk(this.root);
    } catch {
      return { pending: false, failed: 1, files: 0 };
    }
    const issue = this.db.prepare(
      "INSERT OR REPLACE INTO scan_issues(path,reason) VALUES(?,?)",
    );
    const cursor = this.db.prepare("SELECT * FROM cursors WHERE path=?");
    const save = this.db.prepare(
      "INSERT INTO cursors(path,inode,offset,skipping) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET inode=excluded.inode,offset=excluded.offset,skipping=excluded.skipping",
    );
    const upsert = this.db.prepare(
      `INSERT INTO calls(id,session,agent,timestamp,model,project,native,input,write,read,output) VALUES(@id,@session,@agent,@timestamp,@model,@project,@native,@input,@write,@read,@output) ON CONFLICT(id) DO UPDATE SET input=max(input,excluded.input),write=max(write,excluded.write),read=max(read,excluded.read),output=max(output,excluded.output)`,
    );
    for (const path of files) {
      if (signal?.aborted) break;
      const st = await stat(path).catch(() => null);
      if (!st) continue;
      const old = cursor.get(path) as
        { inode: number; offset: number; skipping: number } | undefined;
      let offset =
        old && old.inode === st.ino && old.offset <= st.size ? old.offset : 0;
      let skipping = offset > 0 ? old?.skipping || 0 : 0;
      if (offset === st.size) continue;
      if (remaining <= 0) {
        pending = true;
        continue;
      }
      const length = Math.min(st.size - offset, remaining, 4 * 1024 * 1024);
      remaining -= length;
      const file = await open(path, "r").catch(() => null);
      if (!file) {
        failed++;
        continue;
      }
      let bytes: Buffer;
      try {
        const buffer = Buffer.alloc(length);
        const r = await file.read(buffer, 0, length, offset);
        bytes = buffer.subarray(0, r.bytesRead);
      } finally {
        await file.close();
      }
      const end = bytes.lastIndexOf(10);
      // Never advance past an incomplete JSONL row. Oversize rows are visibly reported.
      if (end < 0) {
        pending = true;
        if (
          bytes.length === 4 * 1024 * 1024 &&
          st.size > offset + bytes.length
        ) {
          save.run(path, st.ino, offset + bytes.length, 1);
          issue.run(path, "oversize row");
          failed++;
        }
        continue;
      }
      const start = skipping ? bytes.indexOf(10) + 1 : 0;
      const lines = bytes
        .subarray(start, end + 1)
        .toString("utf8")
        .split("\n");
      this.db.transaction(() => {
        for (const line of lines) {
          if (!line) continue;
          try {
            const r = usageRecord(JSON.parse(line));
            if (r) upsert.run({ ...r, native: Number(r.native) });
          } catch {
            issue.run(path, "invalid JSONL row");
            failed++;
          }
        }
        save.run(path, st.ino, offset + end + 1, 0);
      })();
      if (offset + end + 1 < st.size) pending = true;
    }
    return {
      pending,
      failed: Math.max(
        failed,
        (
          this.db.prepare("SELECT count(*) n FROM scan_issues").get() as {
            n: number;
          }
        ).n,
      ),
      files: files.length,
    };
  }
}
