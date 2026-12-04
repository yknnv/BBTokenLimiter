import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  copyFile,
  readdir,
  unlink,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { callScope, emptyFilter, type DetailFilter } from "./detail-scope";
import { limitProgress } from "./progress";
import { Continuations, continuationFailure } from "./continuation";
import { Accounts } from "./accounts";
import { windowScope } from "./quota-scope.cjs";
import {
  canonicalProvider,
  isSupported,
  providerIds,
  enforcementFor,
  supportsCompaction,
} from "./providers";
import { OpenCodeCollector } from "./opencode-collector";
import { Compactions } from "./compactions";
import { CodexCollector } from "./codex-collector";
import { Collector } from "./collector";
import { ThreadMeter } from "./thread-meter";
import {
  defaults,
  decide,
  modelFamily,
  total,
  validatePolicy,
  type Policy,
  type Quota,
  type DecisionScope,
} from "./domain";
import { readQuota, advanceQuotaCache, type QuotaCache } from "./quota";

const number = z.number().int().min(0).max(1e12);
const policySchema = z
  .object({
    language: z.enum(["en", "ru"]),
    opencodeDbPath: z.string().max(4096),
    opencodeEnforce: z.boolean(),
    autoCompact: z.boolean(),
    codexConfigDir: z.string().max(4096),
    codexEnforce: z.boolean(),
    claudeConfigDir: z.string().max(4096),
    autoContinue: z.boolean(),
    enabled: z.boolean(),
    enforce: z.boolean(),
    keyLabel: z.string().trim().min(1).max(60),
    accountGroup: z.string().trim().min(1).max(80),
    contextWarn: number,
    contextStop: number,
    quotaWarn: number.max(100),
    quotaStop: number.max(100),
    modelQuotaWarn: number.max(100),
    modelQuotaStop: number.max(100),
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
const filterSchema = z
  .object({
    threadId: z
      .string()
      .regex(/^(thr_[a-z0-9]+|unmapped)$/)
      .nullable(),
    accountId: z.string().max(300).nullable(),
    provider: z.enum(["claude-code", "codex", "acp-opencode"]).nullable(),
    includeUnattributed: z.boolean(),
  })
  .strict();
const concurrencyLimit = z.number().int().min(0).max(10000);
const concurrencyInput = z
  .object({
    globalLimit: concurrencyLimit.nullable(),
    hostOverrides: z
      .array(
        z
          .object({
            hostId: z.string().min(1).max(256),
            limit: concurrencyLimit,
          })
          .strict(),
      )
      .max(256),
  })
  .strict();
const concurrencyConfiguration = concurrencyInput.extend({
  hosts: z.array(
    z
      .object({
        id: z.string(),
        name: z.string(),
        status: z.string(),
        availableParallelism: z.number().nullable(),
        automaticLimit: z.number(),
        effectiveLimit: z.number(),
        override: z.number().nullable(),
      })
      .passthrough(),
  ),
});
const concurrencyState = z.object({
  available: z.boolean(),
  running: z.number(),
  configuration: concurrencyConfiguration.nullable(),
});
export const rpcContract = defineRpcContract({
  concurrency: { input: z.null(), output: concurrencyState },
  setConcurrency: { input: concurrencyInput, output: concurrencyState },
  details: { input: filterSchema, output: z.any() },
  continueThread: {
    input: z.object({ threadId: z.string().regex(/^thr_[a-z0-9]+$/) }),
    output: z.object({ threadId: z.string() }),
  },
  threadProgress: {
    input: z.object({ threadId: z.string().regex(/^thr_[a-z0-9]+$/) }),
    output: z.any(),
  },
  dashboard: { input: z.null(), output: z.any() },
  footer: { input: z.null(), output: z.any() },
  configure: { input: policySchema, output: policySchema },
  refresh: { input: z.null(), output: z.object({ ok: z.boolean() }) },
  compact: {
    input: z.object({ threadId: z.string().regex(/^thr_[a-z0-9]+$/) }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  ignoreQuota: {
    input: z
      .object({
        threadId: z.string().regex(/^thr_[a-z0-9]+$/),
        ignore: z.boolean(),
      })
      .strict(),
    output: z.object({ ok: z.boolean(), until: z.number().nullable() }),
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
    opencodeDbPath: {
      type: "string",
      label: "Advanced: OpenCode database override",
      description:
        "Empty: OPENCODE_DB or XDG_DATA_HOME/opencode/opencode.db. Read-only metadata queries.",
      default: "",
    },
    opencodeEnforce: {
      type: "boolean",
      label: "Apply stop thresholds to OpenCode",
      default: false,
    },
    autoCompact: {
      type: "boolean",
      label: "Automatically compact at the thread context stop threshold",
      description:
        "Mutually exclusive with autoContinue; uses the provider and may consume allowance.",
      default: false,
    },
    autoContinue: {
      type: "boolean",
      label: "Automatically continue in a fresh thread at context limit",
      description:
        "Carries a short handoff, not full history. Maximum 3 per chain per 24 h. Never bypasses subscription or daily limits.",
      default: false,
    },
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
    modelQuotaWarn: {
      ...descriptor(
        "Окна отдельных моделей (Fable и др.): предупреждение, % (0 — выкл.)",
        defaults.modelQuotaWarn,
      ),
      experimental_schema: number.max(100),
    },
    modelQuotaStop: {
      ...descriptor(
        "Окна отдельных моделей (Fable и др.): остановка, % (0 — выкл.)",
        defaults.modelQuotaStop,
      ),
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
    "ALTER TABLE calls ADD COLUMN account_id TEXT",
    "CREATE TABLE continuations(source TEXT PRIMARY KEY,target TEXT,root TEXT NOT NULL,created_at INTEGER NOT NULL,error TEXT)",
    "CREATE TABLE opencode_cursors(path TEXT PRIMARY KEY,inode INTEGER NOT NULL,updated INTEGER NOT NULL,id TEXT NOT NULL,swept INTEGER NOT NULL)",
    "CREATE TABLE compactions(thread TEXT PRIMARY KEY,status TEXT NOT NULL,manual INTEGER NOT NULL,resume INTEGER NOT NULL,requested_at INTEGER NOT NULL,completed_at INTEGER,before_tokens INTEGER,after_tokens INTEGER,error TEXT)",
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
  const continuations = new Continuations(db, bb.sdk.threads);
  const codexDir = () =>
    p.codexConfigDir || process.env.CODEX_HOME || join(home, ".codex");
  let codexCollector = new CodexCollector(db, codexDir());
  let codexScan = { pending: true, failed: 0, files: 0 };
  const opencodePath = () =>
    p.opencodeDbPath ||
    process.env.OPENCODE_DB ||
    join(
      process.env.XDG_DATA_HOME || join(home, ".local/share"),
      "opencode/opencode.db",
    );
  let opencodeCollector = new OpenCodeCollector(db, opencodePath());
  let opencodeScan = {
    pending: false,
    failed: 0,
    files: 0,
    status: "not_installed",
  };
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
  /** Per-thread "ignore this subscription window until it resets" choices. */
  type QuotaOverride = { threadId: string; key: string; until: number };
  let overrides: QuotaOverride[] =
    (await bb.storage.kv.get<QuotaOverride[]>("quota-overrides")) || [];
  const liveOverrides = (now = Date.now()) =>
    (overrides = overrides.filter((o) => o.until > now));
  const ignoredFor = (threadId: string) =>
    liveOverrides()
      .filter((o) => o.threadId === threadId)
      .map((o) => o.key);
  const quotaJitter =
    parseInt(instanceId.replace(/-/g, "").slice(0, 4), 16) % 45000;
  let scanState = { pending: true, failed: 0, files: 0 };
  let lastScan = 0;
  let running: Promise<void> | null = null;
  let disposed = false;
  let hookStatus = "не установлен";
  const alerts = new Map<string, string>();
  const pendingStops = new Map<string, string>();
  const pendingContinuationInput = new Map<
    string,
    {
      blocks?: import("@get-bb/plugin-sdk").MessageDispatchHookContext["input"]["blocks"];
      execution?: import("@get-bb/plugin-sdk").MessageDispatchHookContext["requestedExecution"];
    }
  >();
  let settingsTask = Promise.resolve();
  const compacting = new Set<string>();
  const compactions = new Compactions(db, bb.sdk.threads, compacting, {
    guard: guardNonContext,
    limit: () => p.contextStop,
    autoEnabled: () => p.enabled && p.enforce && p.autoCompact && !policyError,
  });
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
  async function threadDecision(
    id: string,
    provider = "claude-code",
    requestedModel: string | null = null,
  ) {
    provider = canonicalProvider(provider);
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
    // The provider snapshot may lack a session id; the indexed thread↔session link still knows the model.
    const lastModel = (
      db
        .prepare(
          "SELECT model FROM calls WHERE native=0 AND (session=? OR session IN (SELECT session FROM session_threads WHERE thread=?)) ORDER BY timestamp DESC LIMIT 1",
        )
        .get(session, id) as { model: string } | undefined
    )?.model;
    let selectedModel = requestedModel;
    if (!selectedModel) {
      try {
        selectedModel =
          (await bb.sdk.threads.defaultExecutionOptions({ threadId: id }))
            ?.model || null;
      } catch {}
      selectedModel ||= state.usage?.snapshot?.model || lastModel || null;
    }
    const scope: DecisionScope = {
      model: modelFamily(selectedModel),
      ignored: ignoredFor(id),
    };
    return {
      context,
      session,
      scope,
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
        Date.now(),
        scope,
      ),
    };
  }
  function providerQuota(provider: string): Quota {
    provider = canonicalProvider(provider);
    if (provider === "claude-code") return quota;
    const matches = accounts.value.filter((a) => a.provider === provider);
    // Without a thread-to-account routing identity, never stop an account using another account's quota.
    if (matches.length !== 1 || matches[0].status !== "ok")
      return { checkedAt: 0, status: "unknown", windows: [] };
    const a = matches[0];
    return {
      checkedAt: a.observedAt || 0,
      status: a.status,
      windows: a.windows.map(accountWindow),
    };
  }
  function accountWindow(
    w: (typeof accounts.value)[number]["windows"][number],
  ) {
    return {
      name: w.label,
      percent: w.usedPercent,
      resetsAt: w.resetsAt,
      id: w.id,
      model: windowScope({
        id: w.id,
        model: w.model,
        name: w.label,
        percent: w.usedPercent,
        resetsAt: w.resetsAt,
      }),
    };
  }
  async function guardNonContext(id: string) {
    if (policyError) throw new Error(policyError);
    const t = await bb.sdk.threads.get({ threadId: id });
    const provider = canonicalProvider(t.providerId);
    const info = await threadDecision(id, provider);
    const calls = info.session
      ? aggregate("WHERE session=?", [info.session]).calls
      : 0;
    const other = decide(
      { ...p, contextWarn: 0, contextStop: 0 },
      null,
      total(
        aggregate("WHERE timestamp>=? AND provider=?", [
          Date.now() - 86400000,
          provider,
        ]),
      ),
      calls,
      providerQuota(provider),
      Date.now(),
      info.scope,
    );
    if (other.level === "stop")
      throw new Error(
        (p.language === "ru"
          ? "Сжатие не снимает лимиты подписки или бюджета: "
          : "Compaction cannot bypass subscription or budget limits: ") +
          other.reasons.join("; "),
      );
  }
  async function continueAtContext(
    id: string,
    blocks?: import("@get-bb/plugin-sdk").MessageDispatchHookContext["input"]["blocks"],
    execution?: import("@get-bb/plugin-sdk").MessageDispatchHookContext["requestedExecution"],
    manual = false,
  ) {
    if (policyError) throw new Error(policyError);
    const t = await bb.sdk.threads.get({ threadId: id });
    const info = await threadDecision(id, t.providerId, execution?.model);
    if (!p.contextStop || info.context === null || info.context < p.contextStop)
      throw new Error(
        p.language === "ru"
          ? "Порог контекста не достигнут"
          : "Context threshold not reached",
      );
    const calls = info.session
      ? aggregate("WHERE session=?", [info.session]).calls
      : 0;
    const other = decide(
      { ...p, contextStop: 0, contextWarn: 0 },
      null,
      total(
        aggregate("WHERE timestamp>=? AND provider=?", [
          Date.now() - 86400000,
          t.providerId,
        ]),
      ),
      calls,
      providerQuota(t.providerId),
      Date.now(),
      info.scope,
    );
    if (other.level === "stop")
      throw new Error(
        (p.language === "ru"
          ? "Новый тред не снимает другие лимиты: "
          : "A fresh thread cannot bypass other limits: ") +
          other.reasons.join("; "),
      );
    if (["active", "starting", "stopping"].includes(t.status)) {
      if (blocks) pendingContinuationInput.set(id, { blocks, execution });
      await bb.sdk.threads.stop({ threadId: id });
      const after = await bb.sdk.threads.get({ threadId: id });
      if (["active", "starting", "stopping"].includes(after.status)) {
        const folder = join(stateDirectory, "continuation-requests");
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await atomic(join(folder, "thread-" + id + ".json"), {
          thread: id,
          createdAt: Date.now(),
        });
        throw new Error(
          p.language === "ru"
            ? "Ожидается остановка исходного треда; продолжение создастся после подтверждения"
            : "Waiting for source thread to stop before continuing",
        );
      }
    }
    let target: string;
    try {
      target = await continuations.create(id, blocks, execution);
    } catch (e) {
      pendingContinuationInput.delete(id);
      throw new Error(continuationFailure(e, p.language));
    }
    pendingContinuationInput.delete(id);
    await notify(
      "continued:" + id,
      "continued",
      [
        (p.language === "ru"
          ? "Контекст заполнен. Продолжение: "
          : "Context full. Continue in: ") +
          "@thread:" +
          target,
      ],
      target,
    );
    return target;
  }
  async function writePolicy() {
    // Subscription windows are evaluated per session by the hook: model windows
    // need the session's model and a thread may ignore a window until it resets.
    const accountDecision = decide(
      p,
      null,
      total(
        aggregate("WHERE timestamp>=? AND provider='claude-code'", [
          Date.now() - 86400000,
        ]),
      ),
      0,
      { checkedAt: 0, windows: [], status: "evaluated separately" },
    );
    const quotaStops = quota.windows.flatMap(
      (w) =>
        decide(
          { ...p, dailyWarn: 0, dailyStop: 0 },
          null,
          0,
          0,
          { ...quota, windows: [w] },
          Date.now(),
          { model: windowScope(w) },
        ).quotaStops || [],
    );
    const ignoredSessions: Record<string, string[]> = {};
    for (const o of liveOverrides())
      for (const r of db
        .prepare("SELECT session FROM session_threads WHERE thread=?")
        .all(o.threadId) as { session: string }[])
        (ignoredSessions[r.session] ||= []).push(o.key);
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
      autoContinue: p.autoContinue,
      autoCompact: p.autoCompact,
      contextStop: p.contextStop,
      sessionCallsStop: p.sessionCallsStop,
      sessionCalls,
      stopReasons:
        accountDecision.level === "stop" ? accountDecision.reasons : [],
      quotaStops: quotaStops.map((q) => ({
        key: q.key,
        model: q.model,
        reason: q.reason,
      })),
      ignoredSessions,
      transcriptRoot,
    });
  }
  async function installHooks() {
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    const destination = join(stateDirectory, "hook.cjs");
    // import.meta.url can point at dist/server.js after a managed install.
    let source = fileURLToPath(new URL("./hook.cjs", import.meta.url));
    try {
      await readFile(source);
    } catch {
      source = fileURLToPath(new URL("../hook.cjs", import.meta.url));
    }
    await copyFile(
      join(dirname(source), "quota-scope.cjs"),
      join(stateDirectory, "quota-scope.cjs"),
    );
    await copyFile(source, destination);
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
  async function processContinuationRequests() {
    if (policyError) return;
    const folder = join(stateDirectory, "continuation-requests");
    const files = await readdir(folder).catch(() => []);
    for (const file of files
      .filter((f) => /^[a-zA-Z0-9_-]+\.json$/.test(f))
      .slice(0, 20)) {
      const path = join(folder, file);
      try {
        const raw = await readFile(path, "utf8");
        if (raw.length > 2048) {
          await unlink(path);
          continue;
        }
        const req = JSON.parse(raw);
        if (
          (typeof req.session !== "string" &&
            !(
              typeof req.thread === "string" &&
              /^thr_[a-z0-9]+$/.test(req.thread)
            )) ||
          !Number.isFinite(req.createdAt) ||
          Date.now() - req.createdAt > 86400000
        ) {
          await unlink(path);
          continue;
        }
        if (
          req.manual !== true &&
          (!(p.autoContinue || p.autoCompact) || !p.enabled || !p.enforce)
        )
          continue;
        const link = req.thread
          ? { thread: req.thread }
          : (db
              .prepare("SELECT thread FROM session_threads WHERE session=?")
              .get(req.session) as { thread: string } | undefined);
        if (!link) continue;
        const t = await bb.sdk.threads.get({ threadId: link.thread });
        if (["active", "starting", "stopping"].includes(t.status)) continue;
        try {
          if (req.manual !== true && p.autoCompact) {
            await compactions.enqueue(link.thread, false, true);
            await unlink(path);
            continue;
          }
          const pending = pendingContinuationInput.get(link.thread);
          await continueAtContext(
            link.thread,
            pending?.blocks,
            pending?.execution,
            req.manual === true,
          );
        } catch (e) {
          await notify(
            "continuation-failed:" + link.thread,
            "warn",
            [
              (p.language === "ru"
                ? "Автопродолжение не запущено: "
                : "Continuation did not start: ") + (e as Error).message,
            ],
            link.thread,
          );
        }
        await unlink(path);
      } catch {
        await unlink(path).catch(() => {});
      }
    }
  }
  async function refresh(signal?: AbortSignal) {
    if (running) return running;
    running = (async () => {
      scanState = await collector.scan(signal);
      codexScan = await codexCollector.scan(signal);
      opencodeScan = await opencodeCollector.scan(signal);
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
          windows: a.windows.map(accountWindow),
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
      for (const provider of ["codex", "acp-opencode"]) {
        const global = decide(
          p,
          null,
          total(
            aggregate("WHERE timestamp>=? AND provider=?", [
              Date.now() - 86400000,
              provider,
            ]),
          ),
          0,
          providerQuota(provider),
        );
        await notify(
          "account:" + provider,
          !enforcementFor(p, provider) && global.level === "stop"
            ? "warn"
            : global.level,
          global.reasons,
        );
      }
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
            if (p.autoContinue)
              await continueAtContext(item.id).catch((e) =>
                bb.log.warn(String(e.message)),
              );
            continue;
          }
          if (!isSupported(t.providerId) || compacting.has(item.id)) continue;
          const info = await threadDecision(item.id, t.providerId);
          active.set(item.id, { title: t.title || item.id, ...info });
          await notify(
            item.id,
            !enforcementFor(p, t.providerId) && info.decision.level === "stop"
              ? "warn"
              : info.decision.level,
            info.decision.reasons,
            item.id,
          );
          if (
            p.enabled &&
            enforcementFor(p, t.providerId) &&
            !policyError &&
            info.decision.level === "stop"
          ) {
            if (
              p.autoCompact &&
              p.contextStop > 0 &&
              info.context !== null &&
              info.context >= p.contextStop
            ) {
              try {
                await compactions.enqueue(item.id, false, true);
                continue;
              } catch (e) {
                await notify(
                  "compact-failed:" + item.id,
                  "warn",
                  [(e as Error).message],
                  item.id,
                );
              }
            }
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
            if (confirmed && p.autoContinue)
              await continueAtContext(item.id).catch((e) =>
                bb.log.warn(String(e.message)),
              );
          }
        } catch {
          bb.log.warn(
            "Не удалось проверить или подтвердить остановку одного треда; проверка будет повторена",
          );
        }
      }
      await processContinuationRequests();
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
    const provider = ctx.requestedExecution.providerId || ctx.thread.providerId;
    if (!isSupported(provider)) return { action: "proceed" };
    if (
      compacting.has(ctx.thread.id) ||
      ["queued", "running"].includes(
        compactions.status(ctx.thread.id)?.status || "",
      )
    )
      return {
        action: "wait",
        reason:
          p.language === "ru"
            ? "Идёт сжатие контекста; сообщение сохранено в очереди"
            : "Context compaction is running; input is queued",
        sendAt: Date.now() + 5000,
      };
    if (!p.enabled || !enforcementFor(p, provider))
      return { action: "proceed" };
    if (/^\/compact(?:\s|$)/.test(ctx.input.text.trim()))
      return { action: "proceed" };
    if (policyError)
      return {
        action: "reject",
        message:
          "Token Limiter: " +
          (p.language === "ru" ? "исправьте настройки: " : "fix settings: ") +
          policyError,
      };
    const info = await threadDecision(
      ctx.thread.id,
      provider,
      ctx.requestedExecution.model,
    );
    if (info.decision.level === "stop") {
      if (
        p.autoCompact &&
        p.contextStop > 0 &&
        info.context !== null &&
        info.context >= p.contextStop
      ) {
        try {
          await compactions.enqueue(ctx.thread.id, false, true);
          return {
            action: "wait",
            reason:
              p.language === "ru"
                ? "Достигнут порог контекста. Автосжатие поставлено в очередь; сообщение отправится после него"
                : "Context threshold reached. Compaction queued; your input will be retried after it",
            sendAt: Date.now() + 5000,
          };
        } catch (e) {
          return {
            action: "reject",
            message: "Token Limiter: " + (e as Error).message,
          };
        }
      }

      if (
        p.autoContinue &&
        p.contextStop > 0 &&
        info.context !== null &&
        info.context >= p.contextStop
      ) {
        try {
          const existed = continuations.status(ctx.thread.id)?.target;
          const target = await continueAtContext(
            ctx.thread.id,
            ctx.input.blocks,
            ctx.requestedExecution,
          );
          return {
            action: "reject",
            message:
              (p.language === "ru"
                ? existed
                  ? "Продолжение уже создано. Отправьте сообщение в нём: "
                  : "Этот тред достиг порога контекста. Задача передана в новое продолжение: "
                : "This thread reached its context threshold. The task was transferred to: ") +
              "@thread:" +
              target,
          };
        } catch (e) {
          return {
            action: "reject",
            message: "Token Limiter: " + (e as Error).message,
          };
        }
      }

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
            ? ". Порог достигнут в этом треде. Для контекста: /compact или «Продолжить в новом треде» в полосе Token Limiter. Для подписки: дождитесь сброса (новый тред лимит не обнулит) или нажмите «Игнорировать до сброса» в полосе Token Limiter."
            : ". Open Token Limiter to adjust settings or compact context." +
              (info.decision.quotaStops?.length
                ? " For a subscription window, use “Ignore until reset” in the Token Limiter bar of this thread."
                : "")),
      };
    }
    return { action: "proceed" };
  });
  settings.onChange((next) => {
    const old = configDir();
    const oldCodex = codexDir();
    const oldOpenCode = opencodePath();
    p = {
      ...defaults,
      ...next,
      language: next.language === "ru" ? "ru" : "en",
    };
    validate();
    settingsTask = settingsTask
      .then(async () => {
        if (disposed) return;
        if (oldOpenCode !== opencodePath())
          opencodeCollector = new OpenCodeCollector(db, opencodePath());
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
  const dashboard = async (filter: DetailFilter = emptyFilter) => {
    const scope = callScope(filter, accounts.value);
    const scopedAggregate = (since?: number) =>
      db
        .prepare(
          `SELECT count(*) calls,coalesce(sum(input),0) input,coalesce(sum(write),0) write,coalesce(sum(read),0) read,coalesce(sum(output),0) output FROM calls c WHERE (${scope.where}) ${since ? "AND c.timestamp>=?" : ""}`,
        )
        .get(...scope.args, ...(since ? [since] : []));
    const selectedAccount = accounts.value.find(
      (a) => a.id === filter.accountId,
    );
    const unassignedScope = selectedAccount
      ? callScope(
          {
            ...filter,
            accountId: "unknown",
            provider: selectedAccount.provider,
          },
          accounts.value,
        )
      : null;
    const accountUnassigned = unassignedScope
      ? (
          db
            .prepare(
              `SELECT count(*) n FROM calls c WHERE ${unassignedScope.where}`,
            )
            .get(...unassignedScope.args) as { n: number }
        ).n
      : 0;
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
      opencodeScan,
      storage: {
        databasePath: db.name,
        runtimeDirectory: stateDirectory,
        opencodeDatabase: opencodePath(),
      },
      providers: db
        .prepare(
          `SELECT provider,count(*) calls,sum(input) input,sum(write) write,sum(read) read,sum(output) output FROM calls c WHERE timestamp>=? AND (${scope.where}) GROUP BY provider`,
        )
        .all(Date.now() - 86400000, ...scope.args),
      history: db
        .prepare(
          `SELECT provider,CAST(timestamp/3600000 AS INTEGER)*3600000 hour,sum(input) input,sum(write) write,sum(read) read,sum(output) output FROM calls c WHERE timestamp>=? AND (${scope.where}) GROUP BY provider,hour ORDER BY hour`,
        )
        .all(Date.now() - 7 * 86400000, ...scope.args),
      scan: { ...scanState, lastScan },
      hookStatus,
      filterOptions: {
        threads: threadMeter.report().rows,
        accounts: accounts.value,
      },
      filter,
      accountUnassigned,
      threadStats: threadMeter.report(scope),
      daily: scopedAggregate(Date.now() - 86400000),
      all: scopedAggregate(),
      models: db
        .prepare(
          `SELECT model,count(*) calls,sum(input) input,sum(write) write,sum(read) read,sum(output) output FROM calls c WHERE timestamp>=? AND (${scope.where}) GROUP BY model ORDER BY sum(output) DESC`,
        )
        .all(Date.now() - 86400000, ...scope.args),
      sessions: db
        .prepare(
          `SELECT session,provider,account_id accountId,(SELECT thread FROM session_threads s WHERE s.session=c.session) threadId,max(project) project,count(*) calls,sum(native) nativeCalls,sum(input) input,sum(write) write,sum(read) read,sum(output) output,max(timestamp) lastAt FROM calls c WHERE timestamp>=? AND (${scope.where}) GROUP BY provider,session,account_id ORDER BY sum(input+write+read+output) DESC LIMIT 100`,
        )
        .all(Date.now() - 86400000, ...scope.args),
      active: [...active.entries()]
        .filter(
          ([id]) =>
            !scope.scoped ||
            !!db
              .prepare(
                `SELECT 1 FROM calls c JOIN session_threads l ON c.session=l.session WHERE l.thread=? AND (${scope.where}) LIMIT 1`,
              )
              .get(id, ...scope.args),
        )
        .map(([threadId, v]) => ({
          threadId,
          ...v,
        })),
      journal: db
        .prepare(
          `SELECT j.* FROM journal j WHERE (? IS NULL OR j.thread=?) AND (? IS NULL OR EXISTS(SELECT 1 FROM session_threads s JOIN calls c ON c.session=s.session WHERE s.thread=j.thread AND (${scope.where}))) ORDER BY id DESC LIMIT 100`,
        )
        .all(
          filter.threadId,
          filter.threadId,
          filter.accountId || filter.provider,
          ...scope.args,
        ),
      shared: scope.scoped ? [] : shared,
      now: Date.now(),
    };
  };
  /** Thread concurrency is owned by BB's built-in concurrency-limit plugin; this is only a remote control. */
  async function concurrency(): Promise<z.infer<typeof concurrencyState>> {
    const running = await bb.sdk.threads
      .listRunning()
      .then((l) => l.length)
      .catch(() => 0);
    try {
      const configuration = await bb.sdk.plugins.callRpc({
        pluginId: "concurrency-limit",
        method: "getConfiguration",
        input: null,
        outputSchema: concurrencyConfiguration,
      });
      return { available: true, running, configuration };
    } catch {
      return { available: false, running, configuration: null };
    }
  }
  bb.rpc.register(rpcContract, {
    concurrency,
    setConcurrency: async (input) => {
      await bb.sdk.plugins.callRpc({
        pluginId: "concurrency-limit",
        method: "setConfiguration",
        input,
        outputSchema: concurrencyConfiguration,
      });
      return concurrency();
    },
    dashboard: () => dashboard(),
    details: (filter) => dashboard(filter),
    continueThread: async ({ threadId }) => ({
      threadId: await continueAtContext(threadId, undefined, undefined, true),
    }),
    threadProgress: async ({ threadId }) => {
      const t = await bb.sdk.threads.get({ threadId });
      if (!isSupported(t.providerId)) return null;
      const info = await threadDecision(threadId, t.providerId);
      const calls = info.session
        ? aggregate("WHERE session=?", [info.session]).calls
        : 0;
      const day = total(
        aggregate("WHERE timestamp>=? AND provider=?", [
          Date.now() - 86400000,
          t.providerId,
        ]),
      );
      return {
        threadId,
        provider: t.providerId,
        language: p.language,
        enabled: p.enabled,
        enforce: enforcementFor(p, t.providerId),
        compactSupported: supportsCompaction(t.providerId),
        isCompacting:
          compacting.has(threadId) ||
          ["queued", "running"].includes(
            compactions.status(threadId)?.status || "",
          ),
        compaction: compactions.status(threadId) || null,
        continuation: continuations.status(threadId) || null,
        limits: limitProgress(
          p,
          info.context,
          calls,
          day,
          providerQuota(t.providerId),
          Date.now(),
          info.scope,
        ),
        decision: info.decision,
        model: info.scope.model || null,
        ignorable: (info.decision.quotaStops || []).filter(
          (q) => q.resetsAt && Date.parse(q.resetsAt) > Date.now(),
        ),
        ignored: liveOverrides()
          .filter((o) => o.threadId === threadId)
          .map((o) => ({ key: o.key, until: o.until })),
      };
    },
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
    ignoreQuota: async ({ threadId, ignore }) => {
      const t = await bb.sdk.threads.get({ threadId });
      if (!ignore) {
        overrides = liveOverrides().filter((o) => o.threadId !== threadId);
      } else {
        const info = await threadDecision(threadId, t.providerId);
        const now = Date.now();
        const add = (info.decision.quotaStops || [])
          .map((q) => ({
            threadId,
            key: q.key,
            until: q.resetsAt ? Date.parse(q.resetsAt) : NaN,
          }))
          .filter((o) => Number.isFinite(o.until) && o.until > now);
        if (!add.length)
          throw new Error(
            p.language === "ru"
              ? "Нет окна подписки с известным временем сброса, которое останавливает этот тред"
              : "No subscription window with a known reset time is stopping this thread",
          );
        overrides = [
          ...liveOverrides().filter(
            (o) =>
              !(o.threadId === threadId && add.some((a) => a.key === o.key)),
          ),
          ...add,
        ].slice(-500);
        db.prepare(
          "INSERT INTO journal(timestamp,level,thread,reason) VALUES(?,?,?,?)",
        ).run(
          now,
          "ignored",
          threadId,
          add
            .map((o) => `${o.key} → ${new Date(o.until).toISOString()}`)
            .join("; "),
        );
      }
      await bb.storage.kv.set("quota-overrides", overrides);
      await writePolicy();
      bb.realtime.publish("changed", { updatedAt: Date.now() });
      const mine = overrides.filter((o) => o.threadId === threadId);
      return {
        ok: true,
        until: mine.length ? Math.max(...mine.map((o) => o.until)) : null,
      };
    },
    compact: async ({ threadId }) => {
      const t = await bb.sdk.threads.get({ threadId });
      await compactions.enqueue(
        threadId,
        true,
        ["active", "starting"].includes(t.status),
      );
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
  bb.background.service("context-compaction", {
    async start(signal) {
      while (!signal.aborted) {
        try {
          await compactions.step(signal);
        } catch {
          if (signal.aborted) break;
          bb.log.warn("Context compaction worker paused");
        }
        try {
          await sleep(2000, undefined, { signal });
        } catch {
          break;
        }
      }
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
