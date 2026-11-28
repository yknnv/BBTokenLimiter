export type Usage = {
  input: number;
  write: number;
  read: number;
  output: number;
  calls: number;
};
export const total = (u: Usage) => u.input + u.write + u.read + u.output;
export type Policy = {
  claudeConfigDir: string;
  enabled: boolean;
  enforce: boolean;
  keyLabel: string;
  accountGroup: string;
  contextWarn: number;
  contextStop: number;
  quotaWarn: number;
  quotaStop: number;
  dailyWarn: number;
  dailyStop: number;
  sessionCallsStop: number;
};
export const defaults: Policy = {
  claudeConfigDir: "",
  enabled: true,
  enforce: true,
  keyLabel: "local",
  accountGroup: "claude",
  contextWarn: 80000,
  contextStop: 100000,
  quotaWarn: 80,
  quotaStop: 95,
  dailyWarn: 0,
  dailyStop: 0,
  sessionCallsStop: 0,
};
export type Window = { name: string; percent: number; resetsAt: string | null };
export type Quota = { checkedAt: number; windows: Window[]; status: string };
export type Decision = { level: "ok" | "warn" | "stop"; reasons: string[] };
export function decide(
  p: Policy,
  context: number | null,
  daily: number,
  calls: number,
  quota: Quota,
  now = Date.now(),
): Decision {
  if (!p.enabled) return { level: "ok", reasons: [] };
  const stops: string[] = [],
    warns: string[] = [];
  const check = (value: number, warn: number, stop: number, label: string) => {
    if (stop > 0 && value >= stop) stops.push(label);
    else if (warn > 0 && value >= warn) warns.push(label);
  };
  if (context !== null)
    check(
      context,
      p.contextWarn,
      p.contextStop,
      `Контекст: ${Math.round(context).toLocaleString("ru")} токенов`,
    );
  check(
    daily,
    p.dailyWarn,
    p.dailyStop,
    `Расход за 24 ч: ${daily.toLocaleString("ru")} токенов`,
  );
  check(calls, 0, p.sessionCallsStop, `Обращений в сессии: ${calls}`);
  if (now - quota.checkedAt < 300000)
    for (const w of quota.windows) {
      if (w.resetsAt && Date.parse(w.resetsAt) <= now) continue;
      check(
        w.percent,
        p.quotaWarn,
        p.quotaStop,
        `${w.name}: ${w.percent}% подписки`,
      );
    }
  return {
    level: stops.length ? "stop" : warns.length ? "warn" : "ok",
    reasons: [...stops, ...warns],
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
  for (const [k, v] of Object.entries(p))
    if (
      typeof v === "number" &&
      (!Number.isFinite(v) || v < 0 || !Number.isInteger(v))
    )
      throw new Error(`${k}: нужно целое число от 0`);
  if (p.quotaWarn > 100 || p.quotaStop > 100)
    throw new Error("Процент должен быть от 0 до 100");
  for (const [w, s] of [
    [p.contextWarn, p.contextStop],
    [p.quotaWarn, p.quotaStop],
    [p.dailyWarn, p.dailyStop],
  ])
    if (w && s && w >= s)
      throw new Error("Порог предупреждения должен быть ниже порога остановки");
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
