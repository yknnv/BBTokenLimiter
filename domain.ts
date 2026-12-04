export type Usage = {
  input: number;
  write: number;
  read: number;
  output: number;
  calls: number;
};
export const total = (u: Usage) => u.input + u.write + u.read + u.output;
export type Policy = {
  language: "en" | "ru";
  opencodeDbPath: string;
  opencodeEnforce: boolean;
  autoCompact: boolean;
  codexConfigDir: string;
  codexEnforce: boolean;
  claudeConfigDir: string;
  autoContinue: boolean;
  enabled: boolean;
  enforce: boolean;
  keyLabel: string;
  accountGroup: string;
  contextWarn: number;
  contextStop: number;
  quotaWarn: number;
  quotaStop: number;
  modelQuotaWarn: number;
  modelQuotaStop: number;
  dailyWarn: number;
  dailyStop: number;
  sessionCallsStop: number;
};
export const defaults: Policy = {
  language: "en",
  opencodeDbPath: "",
  opencodeEnforce: false,
  autoCompact: false,
  codexConfigDir: "",
  codexEnforce: false,
  claudeConfigDir: "",
  autoContinue: false,
  enabled: true,
  enforce: true,
  keyLabel: "local",
  accountGroup: "claude",
  contextWarn: 80000,
  contextStop: 100000,
  quotaWarn: 80,
  quotaStop: 95,
  modelQuotaWarn: 80,
  modelQuotaStop: 95,
  dailyWarn: 0,
  dailyStop: 0,
  sessionCallsStop: 0,
};
export type Window = {
  name: string;
  percent: number;
  resetsAt: string | null;
  /** Set when the provider reports a window that only limits one model family (for example Fable). */
  model?: string | null;
};
export type Quota = { checkedAt: number; windows: Window[]; status: string };
/** A subscription window the thread is stopped by; ignorable until its reset. */
export type QuotaStop = {
  key: string;
  model: string | null;
  resetsAt: string | null;
  reason: string;
};
export type Decision = {
  level: "ok" | "warn" | "stop";
  reasons: string[];
  quotaStops?: QuotaStop[];
};
/** What a decision is about: the thread's model and subscription windows the user chose to ignore. */
export type DecisionScope = {
  model?: string | null;
  ignored?: readonly string[];
};
const families = ["fable", "opus", "sonnet", "haiku"];
/** Normalize a model id or window label to a comparable family ("claude-fable-5-2" → "fable"). */
export function modelFamily(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.toLowerCase();
  return families.find((f) => v.includes(f)) || v.trim() || null;
}
/** A model-specific window applies to a thread only when the thread uses that model; unknown models stay conservative. */
export function windowApplies(w: Window, model?: string | null) {
  if (!w.model) return true;
  const thread = modelFamily(model);
  if (!thread) return true;
  const own = modelFamily(w.model)!;
  return own === thread || thread.includes(own) || own.includes(thread);
}
export const quotaThresholds = (p: Policy, w: Window) =>
  w.model
    ? { warn: p.modelQuotaWarn, stop: p.modelQuotaStop }
    : { warn: p.quotaWarn, stop: p.quotaStop };
export function decide(
  p: Policy,
  context: number | null,
  daily: number,
  calls: number,
  quota: Quota,
  now = Date.now(),
  scope: DecisionScope = {},
): Decision {
  if (!p.enabled) return { level: "ok", reasons: [] };
  const ru = p.language === "ru";
  const stops: string[] = [],
    warns: string[] = [],
    quotaStops: QuotaStop[] = [];
  const check = (value: number, warn: number, stop: number, label: string) => {
    if (stop > 0 && value >= stop) {
      stops.push(label);
      return true;
    } else if (warn > 0 && value >= warn) warns.push(label);
    return false;
  };
  if (context !== null)
    check(
      context,
      p.contextWarn,
      p.contextStop,
      `${ru ? "Контекст" : "Context"}: ${Math.round(context).toLocaleString(p.language)} ${ru ? "токенов" : "tokens"}`,
    );
  check(
    daily,
    p.dailyWarn,
    p.dailyStop,
    `${ru ? "Расход за 24 ч" : "24-hour usage"}: ${daily.toLocaleString(p.language)} ${ru ? "токенов" : "tokens"}`,
  );
  check(
    calls,
    0,
    p.sessionCallsStop,
    `${ru ? "Обращений в сессии" : "Session calls"}: ${calls}`,
  );
  if (now - quota.checkedAt < 300000)
    for (const w of quota.windows) {
      if (w.resetsAt && Date.parse(w.resetsAt) <= now) continue;
      if (!windowApplies(w, scope.model)) continue;
      const { warn, stop } = quotaThresholds(p, w);
      const label = `${w.name}: ${w.percent}% ${ru ? "подписки" : "subscription usage"}`;
      if (scope.ignored?.includes(w.name)) {
        if ((stop > 0 && w.percent >= stop) || (warn > 0 && w.percent >= warn))
          warns.push(
            label +
              (ru ? " · игнорируется до сброса" : " · ignored until reset"),
          );
        continue;
      }
      if (check(w.percent, warn, stop, label))
        quotaStops.push({
          key: w.name,
          model: w.model || null,
          resetsAt: w.resetsAt,
          reason: label,
        });
    }
  return {
    level: stops.length ? "stop" : warns.length ? "warn" : "ok",
    reasons: [...stops, ...warns],
    ...(quotaStops.length ? { quotaStops } : {}),
  };
}
export function usageRecord(r: any) {
  const m = r?.message,
    u = m?.usage;
  if (r?.type !== "assistant" || !m?.id || !u || m.model === "<synthetic>")
    return null;
  const n = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  const stamp = Date.parse(r.timestamp);
  if (!Number.isFinite(stamp)) return null;
  return {
    id: String(m.id),
    session: String(r.sessionId || ""),
    agent: String(r.agentId || ""),
    timestamp: stamp,
    model: String(m.model || "unknown"),
    project: String(r.cwd || ""),
    native: !!r.isSidechain,
    input: n(u.input_tokens),
    write: n(u.cache_creation_input_tokens),
    read: n(u.cache_read_input_tokens),
    output: n(u.output_tokens),
  };
}
export function validatePolicy(p: Policy) {
  if (p.autoCompact && p.autoContinue)
    throw new Error(
      p.language === "ru"
        ? "Выберите одно действие: сжатие или новый тред"
        : "Choose one context action: compact or a new thread",
    );
  if (
    p.opencodeDbPath &&
    !p.opencodeDbPath.startsWith("/") &&
    !/^[A-Za-z]:[\\/]/.test(p.opencodeDbPath)
  )
    throw new Error("OpenCode database path must be absolute");
  for (const [k, v] of Object.entries(p))
    if (
      typeof v === "number" &&
      (!Number.isFinite(v) || v < 0 || !Number.isInteger(v))
    )
      throw new Error(`${k}: нужно целое число от 0`);
  if (
    p.quotaWarn > 100 ||
    p.quotaStop > 100 ||
    p.modelQuotaWarn > 100 ||
    p.modelQuotaStop > 100
  )
    throw new Error("Процент должен быть от 0 до 100");
  for (const [w, s] of [
    [p.contextWarn, p.contextStop],
    [p.quotaWarn, p.quotaStop],
    [p.modelQuotaWarn, p.modelQuotaStop],
    [p.dailyWarn, p.dailyStop],
  ])
    if (w && s && w >= s)
      throw new Error("Порог предупреждения должен быть ниже порога остановки");
  if (
    p.codexConfigDir &&
    !p.codexConfigDir.startsWith("/") &&
    !/^[A-Za-z]:[\\/]/.test(p.codexConfigDir)
  )
    throw new Error("Codex directory must be an absolute path");
  if (
    p.claudeConfigDir.length > 4096 ||
    (p.claudeConfigDir &&
      !p.claudeConfigDir.startsWith("/") &&
      !/^[A-Za-z]:[\\/]/.test(p.claudeConfigDir))
  )
    throw new Error("Claude config directory must be an absolute path");
  if (
    !p.keyLabel.trim() ||
    p.keyLabel.length > 60 ||
    p.accountGroup.length > 80
  )
    throw new Error("Проверьте название ключа и группы подписки");
  return p;
}
