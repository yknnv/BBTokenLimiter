import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, writeFile, rename, copyFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { Accounts } from "./accounts";
import { CodexCollector } from "./codex-collector";
import { Collector } from "./collector";
import { ThreadMeter } from "./thread-meter";
import {
  defaults,
  decide,
  total,
  validatePolicy,
  type Policy,
  type Quota,
} from "./domain";
import { readQuota, advanceQuotaCache, type QuotaCache } from "./quota";

const number = z.number().int().min(0).max(1e12);
const policySchema = z
  .object({
    language: z.enum(["en", "ru"]),
    codexConfigDir: z.string().max(4096),
    codexEnforce: z.boolean(),
    claudeConfigDir: z.string().max(4096),
    enabled: z.boolean(),
    enforce: z.boolean(),
    keyLabel: z.string().trim().min(1).max(60),
    accountGroup: z.string().trim().min(1).max(80),
    contextWarn: number,
    contextStop: number,
    quotaWarn: number.max(100),
    quotaStop: number.max(100),
    dailyWarn: number,
    dailyStop: number,
    sessionCallsStop: number,
  })
  .strict()
  .superRefine((p, ctx) => {
    try {
      validatePolicy(p);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: (e as Error).message });
    }
  });
export const rpcContract = defineRpcContract({
  dashboard: { input: z.null(), output: z.any() },
  footer: { input: z.null(), output: z.any() },
  configure: { input: policySchema, output: policySchema },
  refresh: { input: z.null(), output: z.object({ ok: z.boolean() }) },
  compact: {
    input: z.object({ threadId: z.string().regex(/^thr_[a-z0-9]+$/) }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
});
async function atomic(path: string, value: unknown) {
  const tmp = path + ".tmp-" + randomUUID();
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, path);
}

export async function createPlugin(
  bb: BbPluginApi,
  options: {
    home?: string;
    readQuota?: typeof readQuota;
    skipHookInstall?: boolean;
  } = {},
) {
  const home = options.home || homedir();
  const stateDirectory = join(home, ".local/share/bb-token-limiter");
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const loadQuota = options.readQuota || readQuota;
  const descriptor = (label: string, value: number) => ({
    type: "number" as const,
    label,
    default: value,
    experimental_schema: number,
  });
  const settings = bb.settings.define({
    language: {
      type: "select",
      label: "Language / Язык",
      options: ["en", "ru"],
      experimental_optionLabels: { en: "English", ru: "Русский" },
      default: "en",
    },
    codexConfigDir: {
      type: "string",
      label: "Advanced: Codex directory override",
      description:
        "Leave empty for automatic detection (CODEX_HOME or ~/.codex).",
      default: "",
    },
    codexEnforce: {
      type: "boolean",
      label: "Apply stop thresholds to Codex",
      description:
        "Off by default for existing installations. Enable after reviewing your context thresholds. Stopping a Codex Goal pauses it.",
      default: false,
    },
    claudeConfigDir: {
      type: "string",
      label: "Claude config directory (empty = automatic)",
      default: "",
    },
    enabled: {
      type: "boolean",
      label: "Включить контроль и предупреждения",
      default: defaults.enabled,
    },
    enforce: {
      type: "boolean",
      label: "Останавливать при превышении порога",
      default: defaults.enforce,
    },
    keyLabel: {
      type: "string",
      label: "Advanced: BB instance display name",
      default: defaults.keyLabel,
    },
    accountGroup: {
      type: "string",
      label: "Advanced: legacy administrator export group",
      default: defaults.accountGroup,
    },
    contextWarn: descriptor(
      "Контекст: предупреждение, токены (0 — выкл.)",
      defaults.contextWarn,
    ),
    contextStop: descriptor(
      "Контекст: остановка, токены (0 — выкл.)",
      defaults.contextStop,
    ),
    quotaWarn: {
      ...descriptor(
        "Подписка: предупреждение, % (0 — выкл.)",
        defaults.quotaWarn,
      ),
      experimental_schema: number.max(100),
    },
    quotaStop: {
      ...descriptor("Подписка: остановка, % (0 — выкл.)", defaults.quotaStop),
      experimental_schema: number.max(100),
    },
    dailyWarn: descriptor("Токены за 24 часа: предупреждение (0 — выкл.)", 0),
    dailyStop: descriptor("Токены за 24 часа: остановка (0 — выкл.)", 0),
    sessionCallsStop: descriptor(
      "Обращения в сессии: остановка (0 — выкл.)",
      0,
    ),
  });
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE calls(id TEXT PRIMARY KEY,session TEXT NOT NULL,agent TEXT NOT NULL,timestamp INTEGER NOT NULL,model TEXT NOT NULL,project TEXT NOT NULL,native INTEGER NOT NULL,input INTEGER NOT NULL,write INTEGER NOT NULL,read INTEGER NOT NULL,output INTEGER NOT NULL)",
    "CREATE INDEX calls_time ON calls(timestamp)",
    "CREATE INDEX calls_session ON calls(session,timestamp)",
    "CREATE TABLE cursors(path TEXT PRIMARY KEY,inode INTEGER NOT NULL,offset INTEGER NOT NULL,skipping INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE journal(id INTEGER PRIMARY KEY AUTOINCREMENT,timestamp INTEGER NOT NULL,level TEXT NOT NULL,thread TEXT,reason TEXT NOT NULL)",
    "CREATE TABLE scan_issues(path TEXT PRIMARY KEY,reason TEXT NOT NULL)",
    "CREATE TABLE thread_index(id TEXT PRIMARY KEY,title TEXT NOT NULL,project TEXT NOT NULL,parent TEXT,status TEXT NOT NULL,provider TEXT NOT NULL,archived INTEGER NOT NULL,indexed_at INTEGER NOT NULL,identity_seq INTEGER NOT NULL,context INTEGER,estimated INTEGER)",
    "CREATE TABLE session_threads(session TEXT PRIMARY KEY,thread TEXT NOT NULL)",
    "CREATE INDEX session_threads_thread ON session_threads(thread)",
    "UPDATE thread_index SET indexed_at=0,identity_seq=0",
    "ALTER TABLE calls ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude-code'",
    "CREATE TABLE codex_cursors(path TEXT PRIMARY KEY,inode INTEGER NOT NULL,offset INTEGER NOT NULL,state TEXT NOT NULL,skipping INTEGER NOT NULL DEFAULT 0)",
    "CREATE INDEX calls_provider_time ON calls(provider,timestamp)",
  ]);
  const instanceId =
    (await bb.storage.kv.get<string>("instance-id")) || randomUUID();
  await bb.storage.kv.set("instance-id", instanceId);
  const initial = await settings.get();
  let p: Policy = {
    ...defaults,
    ...initial,
    language: initial.language === "ru" ? "ru" : "en",
  };
  const accounts = new Accounts(bb.sdk.plugins);
  const codexDir = () =>
    p.codexConfigDir || process.env.CODEX_HOME || join(home, ".codex");
  let codexCollector = new CodexCollector(db, codexDir());
  let codexScan = { pending: true, failed: 0, files: 0 };
  let policyError: string | null = null;
  const validate = () => {
    try {
      validatePolicy(p);
      policyError = null;
    } catch (e) {
      policyError = (e as Error).message;
    }
  };
  validate();
  let quotaCache = await bb.storage.kv.get<QuotaCache>("quota-cache");
  const quotaSource = () => configDir() + "|" + p.accountGroup;
  if (!quotaCache || quotaCache.source !== quotaSource())
    quotaCache = {
      source: quotaSource(),
      value: { checkedAt: 0, windows: [], status: "Ещё не проверено" },
      nextAttemptAt: 0,
      failures: 0,
    };
  let quota: Quota = quotaCache.value;
  const quotaJitter =
    parseInt(instanceId.replace(/-/g, "").slice(0, 4), 16) % 45000;
  let scanState = { pending: true, failed: 0, files: 0 };
  let lastScan = 0;
  let running: Promise<void> | null = null;
  let disposed = false;
  let hookStatus = "не установлен";
  const alerts = new Map<string, string>();
  const pendingStops = new Map<string, string>();
  let settingsTask = Promise.resolve();
  const compacting = new Set<string>();
  const active = new Map<
    string,
    {
      title: string;
      context: number | null;
      session: string | null;
      decision: ReturnType<typeof decide>;
    }
  >();
  function configDir() {
    return (
      p.claudeConfigDir.trim() ||
      process.env.CLAUDE_CONFIG_DIR ||
      join(home, ".claude")
    );
  }
  let transcriptRoot = join(configDir(), "projects");
  let collector = new Collector(db, transcriptRoot);
  const aggregate = (where: string = "", args: unknown[] = []) =>
    db
      .prepare(
        `SELECT count(*) calls,coalesce(sum(input),0) input,coalesce(sum(write),0) write,coalesce(sum(read),0) read,coalesce(sum(output),0) output FROM calls ${where}`,
      )
      .get(...args) as {
      calls: number;
      input: number;
      write: number;
      read: number;
      output: number;
    };
  const daily = () => aggregate("WHERE timestamp>=?", [Date.now() - 86400000]);
  async function notify(
    key: string,
    level: string,
    reasons: string[],
    threadId?: string,
  ) {
    if (level === "ok") {
      alerts.delete(key);
      return;
    }
    const signature =
      level + ":" + reasons.map((r) => r.replace(/[\d\s.,]+/g, "")).join("|");
    if (alerts.get(key) === signature) return;
    alerts.set(key, signature);
    const reason = reasons.join("; ");
    db.prepare(
      "INSERT INTO journal(timestamp,level,thread,reason) VALUES(?,?,?,?)",
    ).run(Date.now(), level, threadId || null, reason);
    db.prepare(
      "DELETE FROM journal WHERE id NOT IN (SELECT id FROM journal ORDER BY id DESC LIMIT 500)",
    ).run();
    bb.realtime.publish("alert", { level, reason, threadId: threadId || null });
    try {
      await bb.sdk.plugins.callRpc({
        pluginId: "push-notifications",
        method: "notifications.send",
        input: {
          title: "Token Limiter",
          body:
            (level === "stop" && p.enforce
              ? p.language === "ru"
                ? "Порог остановки: "
                : "Stop threshold: "
              : p.language === "ru"
                ? "Предупреждение: "
                : "Warning: ") + reason,
          ...(threadId ? { threadId } : {}),
        },
        outputSchema: z.object({
          ok: z.literal(true),
          channels: z.array(z.string()),
        }),
      });
    } catch {
      bb.log.warn(
        "Уведомление осталось в журнале Token Limiter; push недоступен",
      );
    }
  }
  async function threadDecision(id: string, provider = "claude-code") {
    const state = await bb.sdk.threads.context({ threadId: id });
    const session = state.usage?.snapshot?.providerSessionId || null;
    let context = state.usage?.usedTokens ?? null;
    if (session) {
      const latest = db
        .prepare(
          "SELECT input+write+read+output tokens,timestamp FROM calls WHERE session=? AND native=0 ORDER BY timestamp DESC LIMIT 1",
        )
        .get(session) as { tokens: number; timestamp: number } | undefined;
      if (
        latest &&
        latest.timestamp >
          Date.parse(state.usage?.snapshot?.capturedAt || "1970-01-01")
      )
        context = latest.tokens;
    }
    const calls = session ? aggregate("WHERE session=?", [session]).calls : 0;
    return {
      context,
      session,
      decision: decide(
        p,
        context,
        total(
          aggregate("WHERE timestamp>=? AND provider=?", [
            Date.now() - 86400000,
            provider,
          ]),
        ),
        calls,
        providerQuota(provider),
      ),
    };
  }
  function providerQuota(provider: string): Quota {
    if (provider === "claude-code") return quota;
    const matches = accounts.value.filter((a) => a.provider === provider);
    // Without a thread-to-account routing identity, never stop an account using another account's quota.
    if (matches.length !== 1 || matches[0].status !== "ok")
      return { checkedAt: 0, status: "unknown", windows: [] };
    const a = matches[0];
    return {
      checkedAt: a.observedAt || 0,
      status: a.status,
      windows: a.windows.map((w) => ({
        name: w.label,
        percent: w.usedPercent,
        resetsAt: w.resetsAt,
      })),
    };
  }
  async function writePolicy() {
    const accountDecision = decide(
      p,
      null,
      total(
        aggregate("WHERE timestamp>=? AND provider='claude-code'", [
          Date.now() - 86400000,
        ]),
      ),
      0,
      quota,
    );
    const sessionCalls = Object.fromEntries(
      (
        db
          .prepare("SELECT session,count(*) n FROM calls GROUP BY session")
          .all() as { session: string; n: number }[]
      ).map((r) => [r.session, r.n]),
    );
    await atomic(join(stateDirectory, "policy.json"), {
      updatedAt: Date.now(),
      language: p.language,
      enabled: p.enabled && !policyError && !disposed,
      enforce: p.enforce,
      contextStop: p.contextStop,
      sessionCallsStop: p.sessionCallsStop,
      sessionCalls,
      stopReasons:
        accountDecision.level === "stop" ? accountDecision.reasons : [],
      transcriptRoot,
    });
  }
  async function installHooks() {
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    const destination = join(stateDirectory, "hook.cjs");
    // import.meta.url can point at dist/server.js after a managed install.
    let source = fileURLToPath(new URL("./hook.cjs", import.meta.url));
    try {
      await copyFile(source, destination);
    } catch {
      source = fileURLToPath(new URL("../hook.cjs", import.meta.url));
      await copyFile(source, destination);
    }
    const path = join(configDir(), "settings.json");
    await mkdir(configDir(), { recursive: true, mode: 0o700 });
    let cfg: Record<string, any> = {};
    try {
      cfg = JSON.parse(await readFile(path, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error(
          "Настройки Claude не изменены: не удалось прочитать JSON",
        );
    }
    const command =
      process.platform === "win32"
        ? `node "${destination}"`
        : `node '${destination.replace(/'/g, "'\\''")}'`;
    const hooks = { ...(cfg.hooks || {}) };
    for (const event of ["UserPromptSubmit", "PostToolUse", "SubagentStop"]) {
      const entries = Array.isArray(hooks[event]) ? hooks[event] : [];
      hooks[event] = [
        ...entries.filter(
          (x: any) =>
            !x.hooks?.some(
              (h: any) =>
                typeof h.command === "string" &&
                h.command
                  .replace(/\\/g, "/")
                  .includes("/bb-token-limiter/hook.cjs"),
            ),
        ),
        { hooks: [{ type: "command", command, timeout: 5 }] },
      ];
    }
    if (!cfg.hooks || JSON.stringify(cfg.hooks) !== JSON.stringify(hooks)) {
      if (Object.keys(cfg).length)
        await writeFile(
          join(stateDirectory, "claude-settings.before-guard.json"),
          JSON.stringify(cfg, null, 2),
          { mode: 0o600, flag: "wx" },
        ).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== "EEXIST") throw e;
        });
      await atomic(path, { ...cfg, hooks });
    }
    hookStatus = "установлен";
  }
  async function refresh(signal?: AbortSignal) {
    if (running) return running;
    running = (async () => {
      scanState = await collector.scan(signal);
      codexScan = await codexCollector.scan(signal);
      await accounts.refresh();
      lastScan = Date.now();
      if (quotaCache!.source !== quotaSource())
        quotaCache = {
          source: quotaSource(),
          value: { checkedAt: 0, windows: [], status: "Ещё не проверено" },
          nextAttemptAt: 0,
          failures: 0,
        };
      const claudeAccounts = accounts.value.filter(
        (a) => a.provider === "claude-code",
      );
      if (!accounts.available && Date.now() >= quotaCache!.nextAttemptAt) {
        const reading = await loadQuota(join(configDir(), ".credentials.json"));
        if (disposed || signal?.aborted) return;
        quotaCache = advanceQuotaCache(
          quotaCache!,
          reading,
          Date.now(),
          quotaJitter,
        );
        await bb.storage.kv.set("quota-cache", quotaCache);
      }
      quota = !accounts.available
        ? quotaCache!.value
        : { checkedAt: 0, status: "unknown", windows: [] };
      if (claudeAccounts.length === 1) {
        const a = claudeAccounts[0];
        quota = {
          checkedAt: a.status === "ok" ? a.observedAt || 0 : 0,
          status: a.status,
          windows: a.windows.map((w) => ({
            name: w.label,
            percent: w.usedPercent,
            resetsAt: w.resetsAt,
          })),
        };
      }
      if (disposed || signal?.aborted) return;
      await writePolicy();
      const global = decide(
        p,
        null,
        total(
          aggregate("WHERE timestamp>=? AND provider='claude-code'", [
            Date.now() - 86400000,
          ]),
        ),
        0,
        quota,
      );
      await notify("account", global.level, global.reasons);
      const codexGlobal = decide(
        p,
        null,
        total(
          aggregate("WHERE timestamp>=? AND provider='codex'", [
            Date.now() - 86400000,
          ]),
        ),
        0,
        providerQuota("codex"),
      );
      await notify(
        "account:codex",
        !p.codexEnforce && codexGlobal.level === "stop"
          ? "warn"
          : codexGlobal.level,
        codexGlobal.reasons,
      );
      const list = await bb.sdk.threads.listRunning();
      for (const id of pendingStops.keys())
        if (!list.some((x) => x.id === id)) list.push({ id, hostId: null });
      active.clear();
      for (const item of list) {
        if (signal?.aborted || disposed) break;
        try {
          const details = await bb.sdk.threads.get({ threadId: item.id });
          const t = details;
          if (
            pendingStops.has(item.id) &&
            !["active", "starting", "stopping"].includes(t.status)
          ) {
            db.prepare(
              "INSERT INTO journal(timestamp,level,thread,reason) VALUES(?,?,?,?)",
            ).run(Date.now(), "stopped", item.id, pendingStops.get(item.id));
            pendingStops.delete(item.id);
            continue;
          }
          if (t.providerId !== "claude-code" && t.providerId !== "codex")
            continue;
          const info = await threadDecision(item.id, t.providerId);
          active.set(item.id, { title: t.title || item.id, ...info });
          await notify(
            item.id,
            t.providerId === "codex" &&
              !p.codexEnforce &&
              info.decision.level === "stop"
              ? "warn"
              : info.decision.level,
            info.decision.reasons,
            item.id,
          );
          if (
            p.enabled &&
            p.enforce &&
            (t.providerId !== "codex" || p.codexEnforce) &&
            !policyError &&
            info.decision.level === "stop"
          ) {
            await bb.sdk.threads.stop({ threadId: item.id });
            const after = await bb.sdk.threads.get({ threadId: item.id });
            const confirmed = !["active", "starting", "stopping"].includes(
              after.status,
            );
            if (!confirmed)
              pendingStops.set(item.id, info.decision.reasons.join("; "));
            else pendingStops.delete(item.id);
            db.prepare(
              "INSERT INTO journal(timestamp,level,thread,reason) VALUES(?,?,?,?)",
            ).run(
              Date.now(),
              confirmed ? "stopped" : "stop-requested",
              item.id,
              info.decision.reasons.join("; "),
            );
          }
        } catch {
          bb.log.warn(
            "Не удалось проверить или подтвердить остановку одного треда; проверка будет повторена",
          );
        }
      }
      await atomic(join(stateDirectory, "summary.json"), {
        instanceId,
        keyLabel: p.keyLabel,
        accountGroup: p.accountGroup,
        updatedAt: Date.now(),
        daily: daily(),
        all: aggregate(),
        quota,
      });
      bb.realtime.publish("changed", { updatedAt: Date.now() });
    })().finally(() => {
      running = null;
    });
    return running;
  }
  bb.experimental_hooks.on("message.dispatch", async (ctx) => {
    if (!p.enabled || !p.enforce) return { action: "proceed" };
    const provider = ctx.requestedExecution.providerId || ctx.thread.providerId;
    if (provider !== "claude-code" && provider !== "codex")
      return { action: "proceed" };
    if (provider === "codex" && !p.codexEnforce) return { action: "proceed" };
    if (
      compacting.has(ctx.thread.id) ||
      /^\/compact(?:\s|$)/.test(ctx.input.text.trim())
    )
      return { action: "proceed" };
    if (policyError)
      return {
        action: "reject",
        message:
          "Token Limiter: " +
          (p.language === "ru" ? "исправьте настройки: " : "fix settings: ") +
          policyError,
      };
    const info = await threadDecision(ctx.thread.id, provider);
    if (info.decision.level === "stop") {
      await notify(
        "dispatch:" + ctx.thread.id,
        "stop",
        info.decision.reasons,
        ctx.thread.id,
      );
      return {
        action: "reject",
        message:
          "Token Limiter: " +
          info.decision.reasons.join("; ") +
          (p.language === "ru"
            ? ". Откройте Token Limiter для настроек или сжатия контекста."
            : ". Open Token Limiter to adjust settings or compact context."),
      };
    }
    return { action: "proceed" };
  });
  settings.onChange((next) => {
    const old = configDir();
    const oldCodex = codexDir();
    p = { ...next, language: next.language === "ru" ? "ru" : "en" };
    validate();
    settingsTask = settingsTask
      .then(async () => {
        if (disposed) return;
        if (oldCodex !== codexDir())
          codexCollector = new CodexCollector(db, codexDir());
        if (configDir() !== old) {
          transcriptRoot = join(configDir(), "projects");
          collector = new Collector(db, transcriptRoot);
          quotaCache!.nextAttemptAt = 0;
          try {
            if (!options.skipHookInstall) await installHooks();
          } catch {
            hookStatus = "hook install failed";
          }
        }
        await writePolicy();
        if (!disposed) bb.realtime.publish("changed", {});
      })
      .catch(() => {
        /* A disposed generation must not publish or keep a rejected task. */
      });
  });
  const threadMeter = new ThreadMeter(db, bb.sdk.threads);
  bb.events.on("experimental_thread.events", ({ thread }) =>
    threadMeter.enqueue(thread.id),
  );
  bb.events.on("thread.created", ({ thread }) =>
    threadMeter.enqueue(thread.id),
  );
  const dashboard = async () => {
    let shared: unknown[] = [];
    try {
      const raw = await readFile(join(stateDirectory, "shared.json"), "utf8");
      if (raw.length < 65536) {
        const counter = z.object({
          calls: number,
          input: number,
          write: number,
          read: number,
          output: number,
        });
        const parsed = z
          .array(
            z.object({
              instanceId: z.string().max(100),
              keyLabel: z.string().max(60),
              accountGroup: z.string().max(80),
              updatedAt: z.number().finite(),
              daily: counter,
              quota: z
                .object({
                  checkedAt: z.number().finite(),
                  windows: z
                    .array(
                      z.object({
                        name: z.string().max(80),
                        percent: z.number().min(0).max(100),
                        resetsAt: z.string().max(80).nullable(),
                      }),
                    )
                    .max(20),
                })
                .optional(),
            }),
          )
          .max(100)
          .safeParse(JSON.parse(raw));
        if (parsed.success) shared = parsed.data;
      }
    } catch {}
    return {
      policy: p,
      policyError,
      instanceId,
      quota,
      accounts: accounts.value,
      codexScan,
      providers: db
        .prepare(
          "SELECT provider,count(*) calls,sum(input) input,sum(write) write,sum(read) read,sum(output) output FROM calls WHERE timestamp>=? GROUP BY provider",
        )
        .all(Date.now() - 86400000),
      history: db
        .prepare(
          "SELECT provider,CAST(timestamp/3600000 AS INTEGER)*3600000 hour,sum(input) input,sum(write) write,sum(read) read,sum(output) output FROM calls WHERE timestamp>=? GROUP BY provider,hour ORDER BY hour",
        )
        .all(Date.now() - 7 * 86400000),
      scan: { ...scanState, lastScan },
      hookStatus,
      threadStats: threadMeter.report(),
      daily: daily(),
      all: aggregate(),
      models: db
        .prepare(
          "SELECT model,count(*) calls,sum(input) input,sum(write) write,sum(read) read,sum(output) output FROM calls WHERE timestamp>=? GROUP BY model ORDER BY sum(output) DESC",
        )
        .all(Date.now() - 86400000),
      sessions: db
        .prepare(
          "SELECT session,provider, max(project) project,count(*) calls,sum(native) nativeCalls,sum(input) input,sum(write) write,sum(read) read,sum(output) output,max(timestamp) lastAt FROM calls WHERE timestamp>=? GROUP BY provider,session ORDER BY sum(input+write+read+output) DESC LIMIT 50",
        )
        .all(Date.now() - 86400000),
      active: [...active.entries()].map(([threadId, v]) => ({
        threadId,
        ...v,
      })),
      journal: db
        .prepare("SELECT * FROM journal ORDER BY id DESC LIMIT 50")
        .all(),
      shared,
      now: Date.now(),
    };
  };
  bb.rpc.register(rpcContract, {
    dashboard: () => dashboard(),
    footer: () => ({
      policy: { language: p.language },
      accounts: accounts.value,
      quota,
    }),
    configure: async (next) => {
      await settings.experimental_set(validatePolicy(next));
      return p;
    },
    refresh: async () => {
      await accounts.refresh(true);
      await refresh();
      return { ok: true };
    },
    compact: async ({ threadId }) => {
      const t = await bb.sdk.threads.get({ threadId });
      if (t.providerId !== "claude-code")
        throw new Error("Выберите тред Claude");
      compacting.add(threadId);
      try {
        await bb.sdk.threads.compact({ threadId });
      } finally {
        compacting.delete(threadId);
      }
      return { ok: true };
    },
  });
  bb.cli.register({
    name: "token-limiter",
    summary: "Claude & Codex usage and thresholds / Расход и лимиты",
    commands: [
      {
        name: "status",
        summary: "Статистика и текущие пороги",
        usage: "bb token-limiter status --json",
      },
      {
        name: "refresh",
        summary: "Обновить учёт",
        usage: "bb token-limiter refresh --json",
      },
    ],
    async run(argv) {
      if (argv.includes("refresh")) await refresh();
      return { exitCode: 0, stdout: JSON.stringify(await dashboard()) };
    },
  });
  bb.background.service("thread-index", {
    async start(signal) {
      while (!signal.aborted) {
        try {
          await threadMeter.step(signal);
        } catch {
          if (signal.aborted) break;
          bb.log.warn("Thread statistics indexing paused");
        }
        try {
          await sleep(5000, undefined, { signal });
        } catch {
          break;
        }
      }
    },
  });
  bb.background.service("meter", {
    async start(signal) {
      try {
        if (!options.skipHookInstall) await installHooks();
      } catch {
        hookStatus = "ошибка установки; активные треды контролируются через bb";
        bb.log.warn(hookStatus);
      }
      while (!signal.aborted) {
        try {
          await refresh(signal);
        } catch {
          bb.log.warn("Учёт временно недоступен; повтор через 5 секунд");
        }
        try {
          await sleep(5000, undefined, { signal });
        } catch {
          break;
        }
      }
    },
  });
  bb.onDispose(async () => {
    disposed = true;
    if (running) await running.catch(() => {});
    await settingsTask;
    await atomic(join(stateDirectory, "policy.json"), {
      enabled: false,
      enforce: false,
      updatedAt: Date.now(),
    });
  });
}

export default async function plugin(bb: BbPluginApi) {
  return createPlugin(bb);
}
