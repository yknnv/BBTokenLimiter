import {
  quotaThresholds,
  windowApplies,
  type DecisionScope,
  type Policy,
  type Quota,
} from "./domain";
export type LimitProgress = {
  id: string;
  label: string;
  value: number;
  limit: number;
  warning: number;
  percent: number;
  scope: "thread" | "session" | "provider" | "account";
};
export function limitProgress(
  p: Policy,
  context: number | null,
  calls: number,
  daily: number,
  quota: Quota,
  now = Date.now(),
  scope: DecisionScope = {},
): LimitProgress[] {
  const result: LimitProgress[] = [];
  const add = (
    id: string,
    label: string,
    value: number | null,
    limit: number,
    warning: number,
    scope: LimitProgress["scope"],
  ) => {
    if (value !== null && limit > 0)
      result.push({
        id,
        label,
        value,
        limit,
        warning,
        percent: (value / limit) * 100,
        scope,
      });
  };
  add(
    "context",
    p.language === "ru" ? "Контекст" : "Context",
    context,
    p.contextStop,
    p.contextWarn,
    "thread",
  );
  add(
    "calls",
    p.language === "ru" ? "Обращения сессии" : "Session calls",
    calls,
    p.sessionCallsStop,
    0,
    "session",
  );
  add(
    "daily",
    p.language === "ru" ? "Токены за 24 ч" : "24-hour tokens",
    daily,
    p.dailyStop,
    p.dailyWarn,
    "provider",
  );
  if (now - quota.checkedAt < 300000)
    for (const w of quota.windows)
      if (
        (!w.resetsAt || Date.parse(w.resetsAt) > now) &&
        windowApplies(w, scope.model)
      )
        add(
          "quota:" + w.name,
          w.name,
          w.percent,
          quotaThresholds(p, w).stop,
          quotaThresholds(p, w).warn,
          "account",
        );
  return result;
}
