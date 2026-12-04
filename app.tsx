import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  definePluginApp,
  useRpc,
  useBbNavigate,
  type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { defaults, total, type Policy } from "./domain";
import {
  AccountWidget,
  Mark,
  demoAccounts,
  providerName,
  text,
  type Lang,
} from "./widgets";
import type { Account } from "./accounts";
import { ThreadProgress } from "./thread-progress";
import { emptyFilter, type DetailFilter } from "./detail-scope";
import type { LimitProgress } from "./progress";
import {
  sortThreads,
  type ThreadSort,
  type ThreadSortKey,
} from "./thread-sort";
import { providerIds } from "./providers";
import { styles } from "./styles";
import {
  footerLabel,
  publishFooter,
  resetFooter,
  mountFooterIndicator,
} from "./footer-indicator";
import { ConcurrencyControl } from "./concurrency";
function useDashboard(compact = false, filter?: DetailFilter) {
  const filterKey = filter ? JSON.stringify(filter) : "";
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<any>(null),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(
        compact
          ? await rpc.call("footer")
          : filterKey
            ? await rpc.call("details", JSON.parse(filterKey))
            : await rpc.call("dashboard"),
      );
      setError(false);
    } catch {
      setError(true);
    }
  }, [rpc, compact, filterKey]);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 10000);
    return () => clearInterval(id);
  }, [load]);
  const refresh = async () => {
    setBusy(true);
    try {
      await rpc.call("refresh");
      await load();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return { rpc, data, error, busy, refresh, load };
}
function accountsOf(data: any): Account[] {
  if (data?.accounts?.length)
    return [...data.accounts].sort(
      (a: Account, b: Account) =>
        (providerIds.indexOf(a.provider as any) < 0
          ? 99
          : providerIds.indexOf(a.provider as any)) -
        (providerIds.indexOf(b.provider as any) < 0
          ? 99
          : providerIds.indexOf(b.provider as any)),
    );
  if (data?.quota?.windows?.length)
    return [
      {
        id: "legacy-claude",
        provider: "claude-code",
        label: "Claude Code",
        email: null,
        plan: null,
        status: data.quota.status,
        observedAt: data.quota.checkedAt || null,
        windows: data.quota.windows.map((w: any, i: number) => ({
          id: String(i),
          kind: i === 0 ? "five-hour" : i === 1 ? "weekly" : "custom",
          label: w.name,
          usedPercent: w.percent,
          resetsAt: w.resetsAt,
        })),
      },
    ];
  return [];
}
export function HistoryChart({ rows, lang }: { rows: any[]; lang: Lang }) {
  const t = (en: string, ru: string) => text(lang, en, ru);
  const now = Math.floor(Date.now() / 86400000) * 86400000;
  const days = Array.from({ length: 7 }, (_, i) => now - (6 - i) * 86400000);
  const sums = days.map((day) =>
    providerIds.map((provider) =>
      rows
        .filter(
          (r) =>
            r.provider === provider && r.hour >= day && r.hour < day + 86400000,
        )
        .reduce((s, r) => s + total(r), 0),
    ),
  );
  const max = Math.max(1, ...sums.map((a) => a.reduce((s, v) => s + v, 0)));
  const nf = new Intl.NumberFormat(lang, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  return (
    <div>
      <div className="tl-legend">
        <span style={{ "--series": "#a393f4" } as any}>Claude Code</span>
        <span style={{ "--series": "#67c6a3" } as any}>Codex</span>
        <span style={{ "--series": "#e5bd48" } as any}>OpenCode</span>
        <small>
          {t(
            "All tokens, including cache · UTC days",
            "Все токены, включая кэш · дни UTC",
          )}
        </small>
      </div>
      <svg
        className="tl-chart"
        viewBox="0 0 700 190"
        role="img"
        aria-label={t(
          "Token usage over the last 7 days",
          "Расход токенов за последние 7 дней",
        )}
      >
        <defs>
          {["#a393f4", "#67c6a3", "#e5bd48"].map((c, i) => (
            <linearGradient
              id={"tl-bar-" + i}
              key={c}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={c} />
              <stop offset="100%" stopColor={c} stopOpacity=".55" />
            </linearGradient>
          ))}
        </defs>
        {[0, 0.5, 1].map((v) => (
          <g key={v}>
            <line
              x1="48"
              x2="698"
              y1={155 - v * 125}
              y2={155 - v * 125}
              stroke="currentColor"
              opacity=".09"
            />
            <text
              x="0"
              y={159 - v * 125}
              fill="currentColor"
              opacity=".6"
              fontSize="11"
            >
              {nf.format(max * v)}
            </text>
          </g>
        ))}
        {days.map((day, i) => {
          const x = 70 + i * 90;
          const heights = sums[i].map((v) => (v / max) * 125);
          return (
            <g key={day} className="tl-chart-day">
              <title>
                {new Date(day).toLocaleDateString(lang, { timeZone: "UTC" }) +
                  ": Claude " +
                  nf.format(sums[i][0]) +
                  ", Codex " +
                  nf.format(sums[i][1]) +
                  ", OpenCode " +
                  nf.format(sums[i][2])}
              </title>
              <rect
                x={x - 12}
                y="20"
                width="64"
                height="140"
                rx="8"
                className="tl-chart-hover"
              />
              <rect
                x={x}
                y={155 - heights[0]}
                width="40"
                height={heights[0]}
                rx="3"
                fill="url(#tl-bar-0)"
              />
              <rect
                x={x}
                y={155 - heights[0] - heights[1]}
                width="40"
                height={heights[1]}
                rx="3"
                fill="url(#tl-bar-1)"
              />
              <rect
                x={x}
                y={155 - heights[0] - heights[1] - heights[2]}
                width="40"
                height={heights[2]}
                rx="3"
                fill="url(#tl-bar-2)"
              />
              <text
                x={x + 20}
                y="180"
                fill="currentColor"
                textAnchor="middle"
                fontSize="11"
                opacity=".65"
              >
                {new Date(day).toLocaleDateString(lang, {
                  weekday: "short",
                  timeZone: "UTC",
                })}
              </text>
            </g>
          );
        })}
      </svg>
      {!rows.length && (
        <small>
          {t(
            "No measurements yet. The chart fills automatically.",
            "Измерений пока нет. График заполнится автоматически.",
          )}
        </small>
      )}
    </div>
  );
}
function UsageBreakdown({ usage, lang }: { usage: any; lang: Lang }) {
  const parts = [
    {
      id: "input",
      label: text(lang, "New input", "Новый вход"),
      value: usage.input,
      color: "#aa97ff",
    },
    {
      id: "write",
      label: text(lang, "Cache write", "Запись кэша"),
      value: usage.write,
      color: "#6ab9ed",
    },
    {
      id: "read",
      label: text(lang, "Cache read", "Чтение кэша"),
      value: usage.read,
      color: "#e0b763",
    },
    {
      id: "output",
      label: text(lang, "Output", "Выход"),
      value: usage.output,
      color: "#67c6a3",
    },
  ];
  const sum = total(usage);
  return (
    <section className="tl-card tl-breakdown">
      <div className="tl-row">
        <h2>{text(lang, "Token breakdown", "Структура расхода")}</h2>
        <small>
          {text(
            lang,
            "Last 24 hours · includes cache",
            "Последние 24 часа · включая кэш",
          )}
        </small>
      </div>
      <div
        className="tl-composition"
        role="img"
        aria-label={parts
          .map(
            (p) => p.label + ": " + new Intl.NumberFormat(lang).format(p.value),
          )
          .join("; ")}
      >
        {parts.map((p) => (
          <span
            key={p.id}
            title={p.label + ": " + new Intl.NumberFormat(lang).format(p.value)}
            style={{
              width: (sum ? (p.value / sum) * 100 : 0) + "%",
              background: p.color,
            }}
          />
        ))}
      </div>
      <div className="tl-legend">
        {parts.map((p) => (
          <span key={p.id} style={{ "--series": p.color } as any}>
            {p.label}{" "}
            <strong>
              {sum
                ? new Intl.NumberFormat(lang, {
                    maximumFractionDigits: 1,
                  }).format((p.value / sum) * 100)
                : "0"}
              %
            </strong>
          </span>
        ))}
      </div>
    </section>
  );
}
export function WidgetPreview({ lang }: { lang: Lang }) {
  const t = (en: string, ru: string) => text(lang, en, ru);
  const accounts = demoAccounts();
  return (
    <div className="tl-stack">
      <div className="tl-notice">
        {t(
          "Design preview · demonstration data, not your usage. Reset actions are not exposed by the current provider API.",
          "Предпросмотр дизайна · демонстрационные данные, не ваш расход. Текущий API провайдера не предоставляет действие сброса.",
        )}
      </div>
      <div className="tl-grid">
        <section className="tl-stack">
          <h2>{t("Expanded sidebar widgets", "Раскрытые виджеты сайдбара")}</h2>
          <div className="tl-preview-shell">
            <div className="tl-window-head tl-row">
              <strong>{t("Subscription usage", "Расход подписки")}</strong>
              <div className="tl-window-actions">
                <button
                  disabled
                  aria-label={t("Refresh usage", "Обновить расход")}
                >
                  ↻
                </button>
                <button
                  disabled
                  aria-label={t("Close usage window", "Закрыть окно расхода")}
                >
                  ×
                </button>
              </div>
            </div>
            <div className="tl-stack">
              {accounts.map((a) => (
                <AccountWidget
                  key={a.id}
                  account={a}
                  lang={lang}
                  demoResets={a.provider === "codex" ? 2 : undefined}
                />
              ))}
            </div>
          </div>
        </section>
        <section className="tl-stack">
          <h2>{t("Compact footer preview", "Компактный виджет внизу")}</h2>
          <div>
            <div className="tl-compact-preview">
              <span>▥</span>
              <span>100%</span>
              <span>+1</span>
              <span>↻</span>
            </div>
          </div>
          <p className="muted">
            {t(
              "The persistent footer shows the highest fresh subscription percentage. +N counts the other accounts. Click to open cards; refresh updates the provider cache.",
              "Постоянный индикатор показывает наибольший свежий процент подписки. +N — остальные аккаунты. Нажатие открывает карточки, обновление запрашивает кэш провайдера.",
            )}
          </p>
          <h2>{t("Unavailable measurement", "Недоступное измерение")}</h2>
          <AccountWidget
            account={{
              ...accounts[0],
              id: "unavailable",
              status: "error",
              windows: [],
              observedAt: null,
            }}
            lang={lang}
          />
          <h2>{t("Stale measurement", "Устаревшее измерение")}</h2>
          <AccountWidget
            account={{
              ...accounts[1],
              id: "stale",
              observedAt: Date.now() - 3600000,
            }}
            lang={lang}
          />
        </section>
      </div>
    </div>
  );
}
function FooterIndicator() {
  useEffect(() => () => resetFooter(), []);
  const { data, busy, error, refresh } = useDashboard(true);
  useEffect(() => {
    publishFooter(
      {
        accounts: accountsOf(data),
        language: data?.policy?.language || "en",
        busy,
        error,
      },
      () => {
        void refresh();
      },
    );
  });
  return null;
}
function Footer({
  dismiss,
  provider,
}: {
  dismiss: () => void;
  provider?: string;
}) {
  const navigate = useBbNavigate();
  const { data, error, busy, refresh } = useDashboard(true);
  const lang: Lang = data?.policy?.language || "en";
  const accounts = accountsOf(data).filter(
    (a) => !provider || a.provider === provider,
  );
  return (
    <div className="tl tl-footer">
      <style>{styles}</style>
      <div className="tl-stack">
        <div className="tl-row tl-window-head">
          <strong>{text(lang, "Subscription usage", "Расход подписки")}</strong>
          <div className="tl-window-actions">
            <button
              onClick={() => {
                dismiss();
                navigate.toPluginPanel("token-limiter");
              }}
            >
              {text(lang, "Details →", "Детализация →")}
            </button>
            <button
              aria-label={text(lang, "Refresh usage", "Обновить расход")}
              title={text(lang, "Refresh usage", "Обновить расход")}
              disabled={busy}
              onClick={() => void refresh()}
            >
              ↻
            </button>
            <button
              aria-label={text(
                lang,
                "Close usage window",
                "Закрыть окно расхода",
              )}
              title={text(lang, "Close usage window", "Закрыть окно расхода")}
              onClick={dismiss}
            >
              ×
            </button>
          </div>
        </div>
        {accounts.map((a) => (
          <AccountWidget key={a.id} account={a} lang={lang} />
        ))}
        <ConcurrencyControl lang={lang} compact />
        {!accounts.length && (
          <div className="tl-card">
            <p className="muted">
              {text(
                lang,
                error
                  ? "Could not load usage."
                  : "Connect Claude or Codex in BB → Providers.",
                error
                  ? "Не удалось загрузить расход."
                  : "Подключите Claude или Codex в BB → Providers.",
              )}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
function UsageGuard({ subPath = "" }: { subPath?: string }) {
  const [detailFilter, setDetailFilter] = useState<DetailFilter>({
    ...emptyFilter,
    threadId: /^threads\/(thr_[a-z0-9]+)$/.exec(subPath)?.[1] || null,
  });
  const navigate = useBbNavigate();
  const { rpc, data, error, busy, refresh, load } = useDashboard(
    false,
    detailFilter,
  );
  useEffect(() => {
    const id = /^threads\/(thr_[a-z0-9]+)$/.exec(subPath)?.[1];
    if (id) {
      setDetailFilter({ ...emptyFilter, threadId: id });
      setTab("threads");
    }
  }, [subPath]);
  const [threadSort, setThreadSort] = useState<ThreadSort>({
    key: "tokens",
    direction: "desc",
  });
  const [tab, setTab] = useState("overview"),
    [policy, setPolicy] = useState<Policy>({ ...defaults }),
    [dirty, setDirty] = useState(false),
    [saving, setSaving] = useState(false),
    [message, setMessage] = useState(""),
    [filter, setFilter] = useState(""),
    [period, setPeriod] = useState("day");
  useEffect(() => {
    if (data && !dirty) setPolicy({ ...defaults, ...data.policy });
  }, [data, dirty]);
  const lang = policy.language;
  const t = (en: string, ru: string) => text(lang, en, ru),
    n = (v: number) =>
      Number.isFinite(v) ? new Intl.NumberFormat(lang).format(v) : "—";
  const change = <K extends keyof Policy>(k: K, v: Policy[K]) => {
    setPolicy((p) => ({ ...p, [k]: v }));
    setDirty(true);
    setMessage("");
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await rpc.call("configure", policy);
      setDirty(false);
      setMessage(
        t("Settings saved and applied", "Настройки сохранены и применены"),
      );
      await load();
    } catch {
      setMessage(
        t(
          "Could not save. Warning must be below stop; use non-negative integers.",
          "Не удалось сохранить. Предупреждение должно быть ниже остановки; вводите целые числа от 0.",
        ),
      );
    } finally {
      setSaving(false);
    }
  };
  const allAccounts = accountsOf(data);
  const selectedThread = (
    data?.filterOptions?.threads ||
    data?.threadStats?.rows ||
    []
  ).find((r: any) => r.id === detailFilter.threadId);
  const accounts = allAccounts.filter(
    (a) =>
      (!detailFilter.accountId || detailFilter.accountId === a.id) &&
      (!detailFilter.provider || detailFilter.provider === a.provider) &&
      (!selectedThread?.provider || selectedThread.provider === a.provider),
  );
  const usage = data?.daily || {
    calls: 0,
    input: 0,
    write: 0,
    read: 0,
    output: 0,
  };
  const switchField = (
    key: "enabled" | "enforce" | "codexEnforce" | "opencodeEnforce",
    title: string,
    help: string,
  ) => (
    <label className="tl-switch">
      <span>
        <strong>{title}</strong>
        <small>{help}</small>
      </span>
      <input
        type="checkbox"
        checked={policy[key]}
        onChange={(e) => change(key, e.target.checked)}
      />
    </label>
  );
  const numField = (
    key:
      | "contextWarn"
      | "contextStop"
      | "quotaWarn"
      | "quotaStop"
      | "modelQuotaWarn"
      | "modelQuotaStop"
      | "dailyWarn"
      | "dailyStop"
      | "sessionCallsStop",
    title: string,
  ) => (
    <label className="tl-field">
      <span>{title}</span>
      <input
        aria-label={title}
        type="number"
        min="0"
        max={/quota/i.test(key) ? 100 : 1e12}
        step="1"
        required
        value={policy[key]}
        onChange={(e) => change(key, Number(e.target.value))}
      />
      <small className="tl-recommend">
        {t("Recommended: ", "Рекомендуется: ")}
        {defaults[key] === 0 ? t("off (0)", "выкл. (0)") : n(defaults[key])}
        {/quota/i.test(key) && defaults[key] !== 0 ? "%" : ""}
      </small>
    </label>
  );
  const tabs = [
    ["overview", t("Overview", "Обзор")],
    ["accounts", t("Accounts", "Аккаунты")],
    ["threads", t("Threads", "Треды")],
    ["sessions", t("Sessions", "Сессии")],
    ["events", t("Events", "События")],
    ["settings", t("Settings", "Настройки")],
    ["help", t("Help", "Справка")],
    ["preview", t("Preview", "Предпросмотр")],
  ];
  return (
    <div
      className="tl tl-scroll"
      tabIndex={0}
      role="region"
      aria-label={t("Token Limiter content", "Содержимое Token Limiter")}
    >
      <main className="tl-main">
        <style>{styles}</style>
        <header className="tl-head">
          <div className="tl-brand">
            <Mark />
            <div>
              <h1>Token Limiter</h1>
              <p>
                {t(
                  "Claude & Codex · usage, context and limits",
                  "Claude, Codex и OpenCode · расход, контекст и лимиты",
                )}
              </p>
            </div>
          </div>
          <button disabled={busy} onClick={() => void refresh()}>
            {busy ? t("Refreshing…", "Обновление…") : t("Refresh", "Обновить")}
          </button>
        </header>
        <nav className="tl-nav" aria-label="Token Limiter">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="tl-status">
          <span
            className="tl-dot"
            style={{ background: policy.enabled ? "#67c6a3" : "#959ba6" }}
          />
          {policy.enabled
            ? t("Monitoring enabled", "Контроль включён")
            : t("Monitoring disabled", "Контроль выключен")}
          <span>·</span>
          {policy.enforce
            ? t("Stop at thresholds", "Остановка по порогам")
            : t("Warn only", "Только предупреждения")}
          <span className="tl-badge">
            {accounts.length} {t("accounts", "аккаунта")}
          </span>
        </div>
        {error && (
          <div role="alert" className="tl-notice tl-error">
            {t(
              "Unable to load data. Check plugin status in BB.",
              "Не удалось загрузить данные. Проверьте статус плагина в BB.",
            )}
          </div>
        )}
        {data?.policyError && (
          <div role="alert" className="tl-notice tl-error">
            {data.policyError}
          </div>
        )}
        {(data?.scan?.pending ||
          data?.codexScan?.pending ||
          data?.opencodeScan?.pending) && (
          <div className="tl-notice" style={{ marginBottom: 16 }}>
            {t(
              "Importing local history. Totals are incomplete until the scan finishes.",
              "Импортируется локальная история. Суммы неполные до окончания сканирования.",
            )}
          </div>
        )}
        {["overview", "accounts", "threads", "sessions", "events"].includes(
          tab,
        ) && (
          <div
            className="tl-card tl-detail-filters"
            style={{ marginBottom: 18 }}
          >
            <div className="tl-filter-grid">
              <label className="tl-field">
                <span>{t("Thread", "Тред")}</span>
                <select
                  aria-label={t("Filter by thread", "Фильтр по треду")}
                  value={detailFilter.threadId || ""}
                  onChange={(e) =>
                    setDetailFilter((f) => ({
                      ...f,
                      threadId: e.target.value || null,
                    }))
                  }
                >
                  <option value="">{t("All threads", "Все треды")}</option>
                  <option value="unmapped">
                    {t("Unmapped sessions", "Сессии без треда")}
                  </option>
                  {(
                    data?.filterOptions?.threads ||
                    data?.threadStats?.rows ||
                    []
                  ).map((r: any) => (
                    <option value={r.id} key={r.id}>
                      {r.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tl-field">
                <span>{t("Account", "Аккаунт")}</span>
                <select
                  aria-label={t("Filter by account", "Фильтр по аккаунту")}
                  value={detailFilter.accountId || ""}
                  onChange={(e) =>
                    setDetailFilter((f) => ({
                      ...f,
                      accountId: e.target.value || null,
                    }))
                  }
                >
                  <option value="">{t("All accounts", "Все аккаунты")}</option>
                  <option value="unknown">
                    {t("Account not identified", "Аккаунт не определён")}
                  </option>
                  {allAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {providerName(a.provider)} · {a.email || a.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tl-field">
                <span>{t("Provider", "Провайдер")}</span>
                <select
                  aria-label={t("Provider", "Провайдер")}
                  value={detailFilter.provider || "all"}
                  onChange={(e) =>
                    setDetailFilter((f) => ({
                      ...f,
                      provider:
                        e.target.value === "all" ? null : e.target.value,
                    }))
                  }
                >
                  <option value="all">
                    {t("All providers", "Все провайдеры")}
                  </option>
                  <option value="claude-code">Claude Code</option>
                  <option value="codex">Codex</option>
                  <option value="acp-opencode">OpenCode</option>
                </select>
              </label>
              <button onClick={() => setDetailFilter({ ...emptyFilter })}>
                {t("Reset filters", "Сбросить фильтры")}
              </button>
            </div>
            {detailFilter.accountId && detailFilter.accountId !== "unknown" && (
              <label className="tl-switch">
                <span>
                  <small>
                    {t(
                      "Include this provider’s usage without verified account attribution",
                      "Включать расход этого провайдера без подтверждённой привязки к аккаунту",
                    )}
                  </small>
                </span>
                <input
                  type="checkbox"
                  checked={detailFilter.includeUnattributed}
                  onChange={(e) =>
                    setDetailFilter((f) => ({
                      ...f,
                      includeUnattributed: e.target.checked,
                    }))
                  }
                />
              </label>
            )}
            <small>
              {t(
                "Subscription windows are account-wide. Thread filters apply to local token history. Logs without account identity stay unassigned; signing in does not relabel old usage.",
                "Окна подписки общие для аккаунта. Фильтр треда применяется к локальной истории токенов. Логи без идентификатора аккаунта остаются без привязки; текущий вход не переименовывает историю.",
              )}
            </small>
          </div>
        )}
        {detailFilter.accountId &&
          detailFilter.accountId !== "unknown" &&
          !detailFilter.includeUnattributed &&
          data?.accountUnassigned > 0 && (
            <div className="tl-notice" style={{ marginBottom: 16 }}>
              {t(
                "Some usage has no verified account identity and is excluded from this account filter. Empty results do not mean zero usage. Enable the checkbox above to inspect this provider’s unassigned history.",
                "Часть расхода не содержит подтверждённого аккаунта и исключена из этой выборки. Пустая выборка не означает нулевой расход. Включите флажок выше, чтобы посмотреть историю провайдера без привязки.",
              )}
            </div>
          )}
        {!data && !error ? (
          <p className="muted">{t("Loading…", "Загрузка…")}</p>
        ) : (
          <>
            {tab === "overview" && (
              <div className="tl-stack">
                <div className="tl-metrics">
                  {[
                    [
                      t("Tokens · last 24 hours", "Токены · последние 24 ч"),
                      total(usage),
                    ],
                    [t("Model calls", "Обращения к модели"), usage.calls],
                    [t("Output tokens", "Выходные токены"), usage.output],
                    [t("Cache read tokens", "Чтение кэша"), usage.read],
                  ].map(([label, v], index) => (
                    <div
                      key={label}
                      className="tl-metric"
                      style={
                        {
                          "--metric-accent": [
                            "#aa97ff",
                            "#6ab9ed",
                            "#67c6a3",
                            "#e0b763",
                          ][index],
                        } as any
                      }
                    >
                      <small>{label}</small>
                      <div className="tl-value">{n(Number(v))}</div>
                    </div>
                  ))}
                </div>
                <UsageBreakdown usage={usage} lang={lang} />
                <div className="tl-grid">
                  {accounts.map((a) => (
                    <AccountWidget key={a.id} account={a} lang={lang} />
                  ))}
                </div>
                {!accounts.length && (
                  <div className="tl-card">
                    <h2>
                      {t("Ready when you connect", "Готово к подключению")}
                    </h2>
                    <p className="muted">
                      {t(
                        "Sign in to Claude or Codex in BB → Providers. Accounts and usage appear automatically. No accounting keys to create.",
                        "Войдите в Claude или Codex в BB → Providers. Аккаунты и расход появятся автоматически. Создавать ключи учёта не нужно.",
                      )}
                    </p>
                  </div>
                )}
                <section className="tl-card">
                  <div className="tl-row tl-sectionhead">
                    <h2>{t("Usage over time", "Динамика расхода")}</h2>
                    <span className="tl-badge">7 {t("days", "дней")}</span>
                  </div>
                  <HistoryChart rows={data?.history || []} lang={lang} />
                </section>
                <section className="tl-card">
                  <h2>{t("Active threads", "Активные треды")}</h2>
                  {!data?.active?.length ? (
                    <p className="muted">
                      {t(
                        "No threads currently monitored.",
                        "Сейчас нет тредов под контролем.",
                      )}
                    </p>
                  ) : (
                    data.active.map((a: any) => (
                      <div className="tl-switch" key={a.threadId}>
                        <div>
                          <strong>{a.title}</strong>
                          <small>
                            {t("Context: ", "Контекст: ")}
                            {n(a.context)} · {a.decision.reasons.join("; ")}
                          </small>
                        </div>
                        <span className="tl-badge">{a.decision.level}</span>
                      </div>
                    ))
                  )}
                </section>
                <p className="muted">
                  <small>
                    {t(
                      "Measurements and stops happen between steps. An in-flight request can finish. Token totals are not subscription percentages.",
                      "Измерения и остановка выполняются между шагами. Уже отправленный запрос может завершиться. Сумма токенов не равна проценту подписки.",
                    )}
                  </small>
                </p>
              </div>
            )}
            {tab === "accounts" && (
              <div className="tl-stack">
                <div className="tl-card">
                  <h2>
                    {t("Connected automatically", "Подключаются автоматически")}
                  </h2>
                  <p className="muted">
                    {t(
                      "These are accounts known to your BB providers. Limits come from the provider, not a token-to-percentage estimate. Local thread totals belong to this BB instance; they cannot be reliably split between account changes.",
                      "Это аккаунты подключённых провайдеров BB. Лимиты получены у провайдера, а не вычислены из токенов. Расход тредов относится к этому экземпляру BB; его нельзя достоверно разделить при смене аккаунта.",
                    )}
                  </p>
                </div>
                <div className="tl-grid">
                  {accounts.map((a) => (
                    <AccountWidget key={a.id} account={a} lang={lang} />
                  ))}
                </div>
                {!accounts.length && (
                  <p className="muted">
                    {t(
                      "Connect an account in BB → Providers.",
                      "Подключите аккаунт в BB → Providers.",
                    )}
                  </p>
                )}
                {data?.shared?.length > 0 && (
                  <section className="tl-card">
                    <h2>
                      {t(
                        "Connected BB instances",
                        "Подключённые экземпляры BB",
                      )}
                    </h2>
                    <p className="muted">
                      {t(
                        "Administrator-defined instance names. These are not accounts or API keys. Only aggregate counters are shared.",
                        "Названия экземпляров, заданные администратором. Это не аккаунты и не API-ключи. Передаются только суммарные счётчики.",
                      )}
                    </p>
                    <div className="tl-table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{t("Instance", "Экземпляр")}</th>
                            <th>
                              {t("Model calls / 24 h", "Обращения / 24 ч")}
                            </th>
                            <th>{t("Tokens / 24 h", "Токены / 24 ч")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.shared.map((s: any) => (
                            <tr key={s.instanceId}>
                              <td>{s.keyLabel}</td>
                              <td>{n(s.daily.calls)}</td>
                              <td>{n(total(s.daily))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </div>
            )}
            {tab === "threads" && (
              <section className="tl-card">
                <div className="tl-toolbar">
                  <input
                    aria-label={t("Search threads", "Поиск тредов")}
                    placeholder={t("Search threads…", "Найти тред…")}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                  <select
                    aria-label={t("Statistics period", "Период статистики")}
                    value={period}
                    onChange={(e) => setPeriod(e.target.value)}
                  >
                    <option value="day">
                      {t("Last 24 hours", "Последние 24 часа")}
                    </option>
                    <option value="all">{t("All time", "Всё время")}</option>
                  </select>
                </div>
                <div className="tl-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {(
                          [
                            ["title", t("Thread", "Тред")],
                            ["provider", t("Provider", "Провайдер")],
                            ["calls", t("Calls", "Обращения")],
                            ["tokens", t("Tokens", "Токены")],
                            ["output", t("Output", "Выход")],
                            ["context", t("Context", "Контекст")],
                          ] as [ThreadSortKey, string][]
                        ).map(([key, label]) => (
                          <th
                            key={key}
                            aria-sort={
                              threadSort.key === key
                                ? threadSort.direction === "asc"
                                  ? "ascending"
                                  : "descending"
                                : "none"
                            }
                          >
                            <button
                              className="tl-sort"
                              onClick={() =>
                                setThreadSort({
                                  key,
                                  direction:
                                    threadSort.key === key
                                      ? threadSort.direction === "asc"
                                        ? "desc"
                                        : "asc"
                                      : key === "title" || key === "provider"
                                        ? "asc"
                                        : "desc",
                                })
                              }
                            >
                              {label}
                              <span aria-hidden="true">
                                {threadSort.key === key
                                  ? threadSort.direction === "asc"
                                    ? "↑"
                                    : "↓"
                                  : "↕"}
                              </span>
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sortThreads(
                        (data?.threadStats?.rows || []).filter(
                          (r: any) =>
                            (!detailFilter.provider ||
                              r.provider === detailFilter.provider) &&
                            (r.title || "")
                              .toLowerCase()
                              .includes(filter.toLowerCase()),
                        ),
                        threadSort,
                        period,
                        lang,
                      ).map((r: any) => (
                        <tr key={r.id}>
                          <td className="tl-title-cell">
                            <button
                              style={{
                                border: 0,
                                padding: 0,
                                background: "transparent",
                                textAlign: "left",
                              }}
                              onClick={() => navigate.toThread(r.id)}
                            >
                              <strong>{r.title}</strong>
                            </button>
                            <small>
                              {r.models || "—"}
                              {r.nativeCalls
                                ? " · " +
                                  r.nativeCalls +
                                  " " +
                                  t(
                                    "native subagent calls",
                                    "обращений субагентов",
                                  )
                                : ""}
                            </small>
                          </td>
                          <td>
                            {r.provider
                              ? providerName(r.provider)
                              : "Claude Code"}
                          </td>
                          <td>{n(period === "day" ? r.dayCalls : r.calls)}</td>
                          <td>{n(period === "day" ? r.dayTotal : r.total)}</td>
                          <td>
                            {n(period === "day" ? r.dayOutput : r.output)}
                          </td>
                          <td>
                            {n(r.context)}
                            {r.estimated ? " ≈" : ""}
                            {r.context !== null && policy.contextStop > 0 && (
                              <small
                                className="tl-context-ratio"
                                style={{
                                  color:
                                    r.context >= policy.contextStop
                                      ? "#ed7080"
                                      : r.context >= policy.contextWarn &&
                                          policy.contextWarn > 0
                                        ? "#e0b763"
                                        : "#67c6a3",
                                }}
                              >
                                <span className="tl-mini-meter">
                                  <span
                                    style={{
                                      width:
                                        Math.min(
                                          100,
                                          (r.context / policy.contextStop) *
                                            100,
                                        ) + "%",
                                    }}
                                  />
                                </span>
                                {n((r.context / policy.contextStop) * 100)}%{" "}
                                {t("of configured stop", "порога остановки")}
                              </small>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted">
                  <small>
                    {t("Unmapped calls: ", "Обращения без привязки: ")}
                    {n(data?.threadStats?.unmapped?.calls || 0)} ·{" "}
                    {t("Indexing queue: ", "Очередь индексации: ")}
                    {n(data?.threadStats?.pending || 0)}.{" "}
                    {t(
                      "BB child threads are listed separately.",
                      "Дочерние треды BB показаны отдельно.",
                    )}
                  </small>
                </p>
              </section>
            )}
            {tab === "sessions" && (
              <section className="tl-card">
                <h2>
                  {t("Sessions · last 24 hours", "Сессии · последние 24 часа")}
                </h2>
                <div className="tl-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {[
                          t("Session", "Сессия"),
                          t("Account", "Аккаунт"),
                          t("Thread", "Тред"),
                          t("Provider", "Провайдер"),
                          t("Calls", "Обращения"),
                          t("Input", "Вход"),
                          t("Cache write", "Запись кэша"),
                          t("Cache read", "Чтение кэша"),
                          t("Output", "Выход"),
                        ].map((v) => (
                          <th key={v}>{v}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.sessions || []).map((s: any) => (
                        <tr key={s.provider + ":" + s.session}>
                          <td className="tl-title-cell">
                            <code>{s.session}</code>
                            <small>{s.project}</small>
                          </td>
                          <td>
                            {s.accountId
                              ? allAccounts.find((a) => a.id === s.accountId)
                                  ?.email || s.accountId
                              : t("Not identified", "Не определён")}
                          </td>
                          <td>
                            {s.threadId ? (
                              <button
                                onClick={() => navigate.toThread(s.threadId)}
                              >
                                {(data?.filterOptions?.threads || []).find(
                                  (r: any) => r.id === s.threadId,
                                )?.title || s.threadId}
                              </button>
                            ) : (
                              t("Unmapped", "Без привязки")
                            )}
                          </td>
                          <td>{providerName(s.provider || "claude-code")}</td>
                          {["calls", "input", "write", "read", "output"].map(
                            (k) => (
                              <td key={k}>{n(s[k])}</td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!data?.sessions?.length && (
                  <p className="muted">
                    {t("No sessions yet.", "Сессий пока нет.")}
                  </p>
                )}
              </section>
            )}
            {tab === "events" && (
              <section className="tl-card">
                <h2>{t("Warnings and stops", "Предупреждения и остановки")}</h2>
                {!(data?.journal || []).length && (
                  <p className="muted">
                    {t("No events yet.", "Событий пока нет.")}
                  </p>
                )}
                {(data?.journal || []).map((e: any) => (
                  <div className="tl-switch" key={e.id}>
                    <div>
                      <strong>{e.reason}</strong>
                      <small>
                        {new Date(e.timestamp).toLocaleString(lang)}
                        {e.thread ? " · " + e.thread : ""}
                      </small>
                    </div>
                    <span className="tl-badge">{e.level}</span>
                  </div>
                ))}
              </section>
            )}
            {tab === "settings" && (
              <form className="tl-stack tl-settings" onSubmit={save}>
                <section className="tl-card">
                  <h2>{t("General", "Основные")}</h2>
                  <label
                    className="tl-field"
                    style={{ maxWidth: 280, margin: "16px 0" }}
                  >
                    <span>Language / Язык</span>
                    <select
                      value={lang}
                      onChange={(e) =>
                        change("language", e.target.value as Lang)
                      }
                    >
                      <option value="en">English</option>
                      <option value="ru">Русский</option>
                    </select>
                  </label>
                  {switchField(
                    "enabled",
                    t("Enable monitoring", "Включить контроль"),
                    t(
                      "Enable threshold checks and warnings. Usage collection continues when checks are off.",
                      "Проверять пороги и предупреждать. При выключенном контроле статистика продолжает собираться.",
                    ),
                  )}
                  {switchField(
                    "enforce",
                    t("Stop at thresholds", "Останавливать по порогам"),
                    t(
                      "Block new requests and stop running BB threads between steps. Recommended: on.",
                      "Блокировать новые запросы и останавливать треды BB между шагами. Рекомендуется: вкл.",
                    ),
                  )}
                  <label className="tl-field" style={{ margin: "20px 0" }}>
                    <strong>
                      {t(
                        "At 100% of a thread's context threshold",
                        "При 100% порога контекста треда",
                      )}
                    </strong>
                    <select
                      value={
                        policy.autoCompact
                          ? "compact"
                          : policy.autoContinue
                            ? "new"
                            : "stop"
                      }
                      onChange={(e) => {
                        setPolicy({
                          ...policy,
                          autoCompact: e.target.value === "compact",
                          autoContinue: e.target.value === "new",
                        });
                        setDirty(true);
                      }}
                    >
                      <option value="stop">
                        {t(
                          "Stop and let me decide",
                          "Остановить и дать мне выбрать",
                        )}
                      </option>
                      <option value="compact">
                        {t(
                          "Compact this thread automatically",
                          "Автоматически сжать этот тред",
                        )}
                      </option>
                      <option value="new">
                        {t(
                          "Continue in a new thread",
                          "Продолжить в новом треде",
                        )}
                      </option>
                    </select>
                    <small>
                      {t(
                        "100% means the context stop value below, not subscription usage. Compaction uses the provider's native summary, costs usage and keeps this thread. New-thread continuation keeps the workspace and a short task handoff (max 3 per chain/day). Neither action bypasses subscription or daily caps. Default: stop.",
                        "100% — значение «Контекст: остановка» ниже, а не расход подписки. Сжатие использует штатное резюме провайдера, расходует лимит и сохраняет этот тред. Новый тред сохраняет рабочую среду и краткую передачу задачи (до 3 продолжений на цепочку в сутки). Оба действия соблюдают лимиты подписки и суточный бюджет. По умолчанию: остановка.",
                      )}
                    </small>
                  </label>
                  {switchField(
                    "codexEnforce",
                    t("Apply stops to Codex", "Применять остановку к Codex"),
                    t(
                      "Statistics are always collected. Recommended: off until thresholds are reviewed. Stopping a Codex Goal pauses it.",
                      "Статистика собирается всегда. Рекомендуется: выкл. до проверки порогов. Остановка Codex Goal ставит цель на паузу.",
                    ),
                  )}
                  {switchField(
                    "opencodeEnforce",
                    t(
                      "Apply stops to OpenCode",
                      "Применять остановку к OpenCode",
                    ),
                    t(
                      "Local token statistics are collected automatically. Default: observe only. OpenCode Go quota is separate from providers routed through OpenCode.",
                      "Локальная статистика собирается автоматически. По умолчанию: только наблюдение. Лимиты OpenCode Go отдельны от провайдеров, используемых через OpenCode.",
                    ),
                  )}
                </section>
                <ConcurrencyControl lang={lang} />
                <section className="tl-card">
                  <h2>{t("Limits", "Лимиты")}</h2>
                  <small>
                    {t(
                      "0 disables a threshold. Recommendations below are the defaults, not provider guarantees.",
                      "0 выключает порог. Рекомендации ниже — значения по умолчанию, не гарантии провайдера.",
                    )}
                  </small>
                  <div className="tl-limit">
                    <h3>
                      {t(
                        "Context size · per thread",
                        "Размер контекста · для каждого треда",
                      )}
                    </h3>
                    <p>
                      {t(
                        "Each thread is checked separately against these values. This is the latest conversation size, not accumulated subscription spending. 100% in a thread means reaching its configured stop threshold.",
                        "Каждый тред проверяется отдельно по этим значениям. Это размер текущего контекста диалога, а не накопленный расход подписки. 100% в треде — достижение настроенного ниже порога остановки.",
                      )}
                    </p>
                    <div className="tl-pair">
                      {numField(
                        "contextWarn",
                        t(
                          "Context: warning, tokens",
                          "Контекст: предупреждение, токены",
                        ),
                      )}
                      {numField(
                        "contextStop",
                        t(
                          "Context: stop, tokens",
                          "Контекст: остановка, токены",
                        ),
                      )}
                    </div>
                  </div>
                  <div className="tl-limit">
                    <h3>
                      {t(
                        "Subscription usage · whole account",
                        "Расход подписки · весь аккаунт",
                      )}
                    </h3>
                    <p>
                      {t(
                        "Account-wide usage including other threads and devices. Each 5-hour, weekly or model-specific window is checked separately against these percentages; windows are not added together. Missing or stale values are unknown. Ambiguous account routing disables subscription stops.",
                        "Общий расход аккаунта, включая другие треды и устройства. Каждое окно — 5 часов, неделя или отдельная модель — проверяется по этим процентам отдельно; окна не складываются. Неточные или устаревшие данные считаются неизвестными. Без однозначной привязки к аккаунту остановка по подписке отключена.",
                      )}
                    </p>
                    <div className="tl-pair">
                      {numField(
                        "quotaWarn",
                        t(
                          "Subscription: warning, %",
                          "Подписка: предупреждение, %",
                        ),
                      )}
                      {numField(
                        "quotaStop",
                        t("Subscription: stop, %", "Подписка: остановка, %"),
                      )}
                    </div>
                    <p>
                      {t(
                        "Model-specific windows (for example a separate Fable weekly limit) use their own thresholds below and only affect threads running that model. A thread stopped by a subscription window can ignore it until that window resets from the Token Limiter bar in the thread.",
                        "Отдельные окна моделей (например, недельный лимит Fable) проверяются по своим порогам ниже и затрагивают только треды на этой модели. Тред, остановленный окном подписки, может игнорировать его до сброса окна — кнопкой в полосе Token Limiter треда.",
                      )}
                    </p>
                    <div className="tl-pair">
                      {numField(
                        "modelQuotaWarn",
                        t(
                          "Model window (Fable etc.): warning, %",
                          "Окно модели (Fable и др.): предупреждение, %",
                        ),
                      )}
                      {numField(
                        "modelQuotaStop",
                        t(
                          "Model window (Fable etc.): stop, %",
                          "Окно модели (Fable и др.): остановка, %",
                        ),
                      )}
                    </div>
                  </div>
                  <div className="tl-limit">
                    <h3>
                      {t(
                        "Local token budget · all threads of a provider in this BB · rolling 24 hours",
                        "Локальный бюджет · все треды провайдера в этом BB · 24 часа",
                      )}
                    </h3>
                    <p>
                      {t(
                        "All input, cache and output tokens per provider in this BB. Independent of subscription usage. Keep off until you have a baseline.",
                        "Вход, кэш и выход по провайдеру в этом BB. Независим от лимита подписки. Оставьте выключенным, пока не накопится статистика.",
                      )}
                    </p>
                    <div className="tl-pair">
                      {numField(
                        "dailyWarn",
                        t(
                          "Daily budget: warning",
                          "Суточный бюджет: предупреждение",
                        ),
                      )}
                      {numField(
                        "dailyStop",
                        t("Daily budget: stop", "Суточный бюджет: остановка"),
                      )}
                    </div>
                  </div>
                  <div className="tl-limit">
                    <h3>{t("Calls per session", "Обращения на сессию")}</h3>
                    <p>
                      {t(
                        "A local guard against very long agent loops. A tool action is not necessarily a model call.",
                        "Локальная защита от длинных циклов агента. Действие инструмента не обязательно является обращением к модели.",
                      )}
                    </p>
                    {numField(
                      "sessionCallsStop",
                      t("Session calls: stop", "Обращения в сессии: остановка"),
                    )}
                  </div>
                </section>
                <details>
                  <summary>
                    {t("Advanced · optional", "Расширенные · необязательно")}
                  </summary>
                  <div className="tl-stack">
                    <p className="muted">
                      {t(
                        "Most users can leave everything here unchanged. These are administrator overrides, not sign-in fields.",
                        "Обычно здесь ничего менять не нужно. Это параметры администратора, а не поля входа.",
                      )}
                    </p>
                    {(
                      [
                        "claudeConfigDir",
                        "codexConfigDir",
                        "opencodeDbPath",
                        "keyLabel",
                        "accountGroup",
                      ] as const
                    ).map((key) => (
                      <label className="tl-field" key={key}>
                        <span>
                          {key === "claudeConfigDir"
                            ? t(
                                "Claude directory override",
                                "Переопределить каталог Claude",
                              )
                            : key === "codexConfigDir"
                              ? t(
                                  "Codex directory override",
                                  "Переопределить каталог Codex",
                                )
                              : key === "opencodeDbPath"
                                ? t(
                                    "OpenCode database override",
                                    "Переопределить базу OpenCode",
                                  )
                                : key === "keyLabel"
                                  ? t("BB instance name", "Имя экземпляра BB")
                                  : t(
                                      "Legacy administrator group",
                                      "Старая группа администратора",
                                    )}
                        </span>
                        <input
                          value={policy[key]}
                          placeholder={
                            key.endsWith("Dir") || key === "opencodeDbPath"
                              ? t("Automatic", "Автоматически")
                              : ""
                          }
                          onChange={(e) => change(key, e.target.value)}
                        />
                        <small>
                          {key.endsWith("Dir") || key === "opencodeDbPath"
                            ? t(
                                "Leave empty: uses the provider environment and standard home directory. Override only for a custom installation.",
                                "Оставьте пустым: используется окружение провайдера и стандартный домашний каталог. Меняйте только для нестандартной установки.",
                              )
                            : key === "keyLabel"
                              ? t(
                                  "A display name for optional multi-instance summaries. Not an API key. It does not select an account.",
                                  "Название для необязательных сводок нескольких BB. Не API-ключ и не выбор аккаунта.",
                                )
                              : t(
                                  "Kept for existing administrator exports. Does not merge provider accounts or determine their limits.",
                                  "Сохранено для старых экспортов администратора. Не объединяет аккаунты и не определяет их лимиты.",
                                )}
                        </small>
                      </label>
                    ))}
                  </div>
                </details>
                <div className="tl-save">
                  <button
                    className="primary"
                    type="submit"
                    disabled={saving || !dirty}
                  >
                    {saving
                      ? t("Saving…", "Сохранение…")
                      : t("Save settings", "Сохранить настройки")}
                  </button>
                  {message && <small role="status">{message}</small>}
                </div>
              </form>
            )}
            {tab === "help" && (
              <div className="tl-help">
                {help(lang).map(([q, a]) => (
                  <details key={q}>
                    <summary>{q}</summary>
                    <p>{a}</p>
                  </details>
                ))}
                {data.storage && (
                  <section className="tl-card">
                    <h3>
                      {t("Local data storage", "Локальное хранение данных")}
                    </h3>
                    <p>
                      {t(
                        "Counters and metadata stay on this BB server. These paths belong to the server, not your phone or desktop.",
                        "Счётчики и метаданные хранятся на этом сервере BB. Это пути на сервере, а не на телефоне или компьютере.",
                      )}
                    </p>
                    {Object.entries(data.storage).map(([k, v]) => (
                      <p key={k} style={{ overflowWrap: "anywhere" }}>
                        <strong>{k}</strong>
                        <br />
                        <code>{String(v)}</code>
                      </p>
                    ))}
                  </section>
                )}
                <small>Token Limiter · Iurii Kononov · MIT</small>
              </div>
            )}
            {tab === "preview" && <WidgetPreview lang={lang} />}
          </>
        )}
        {(data?.scan?.failed > 0 ||
          data?.codexScan?.failed > 0 ||
          data?.opencodeScan?.failed > 0) && (
          <details className="tl-coverage">
            <summary>
              {t(
                "Data coverage · some records skipped",
                "Покрытие данных · есть пропуски",
              )}
            </summary>
            <p>
              {t(
                "Some log records are unavailable or too large. Statistics may be incomplete.",
                "Некоторые записи логов недоступны или слишком велики. Статистика может быть неполной.",
              )}
            </p>
          </details>
        )}
      </main>
    </div>
  );
}
function help(lang: Lang) {
  const t = (en: string, ru: string) => text(lang, en, ru);
  return [
    [
      t(
        "What should I do after a context stop?",
        "Что делать после остановки по контексту?",
      ),
      t(
        "The threshold applies to this thread, not necessarily its parent. Its header shows progress toward the configured stop. Choose Continue in a new thread or enable automatic continuation in Settings. It transfers a short task handoff in the same workspace and keeps the source. At most 3 continuations per chain per 24 hours. Subscription/daily stops still apply; budgeted Codex Goals are not moved automatically.",
        "Порог относится к этому треду, не обязательно к его родителю. В заголовке показан процент до настроенной остановки. Нажмите «Продолжить в новом треде» или включите автоматическое продолжение в настройках. Переносятся короткая передача задачи и та же рабочая среда; источник сохраняется. До 3 продолжений на цепочку за 24 часа. Лимиты подписки и суток сохраняются; цели Codex с бюджетом не переносятся автоматически.",
      ),
    ],
    [
      t("How do the detail filters work?", "Как работают фильтры детализации?"),
      t(
        "Thread/account/provider filters apply to local metrics, charts, sessions and events. Account windows are shared across threads. Usage without a recorded account identity is unassigned, not relabelled to the current login. Include it explicitly with the checkbox if needed. Fable and other provider-specific windows keep their own names.",
        "Фильтры треда, аккаунта и провайдера действуют на локальные счётчики, графики, сессии и события. Окна аккаунта общие для тредов. Расход без идентификатора аккаунта остаётся без привязки, а не приписывается текущему входу. При необходимости включите его отдельным флажком. Fable и другие окна провайдера сохраняют свои названия.",
      ),
    ],
    [
      t("How do I get started?", "Как начать?"),
      t(
        "Sign in to Claude or Codex in BB → Providers. Open this plugin. Account cards and local statistics appear automatically. No separate keys or passwords are needed.",
        "Войдите в Claude или Codex в BB → Providers и откройте плагин. Аккаунты и локальная статистика появятся автоматически. Отдельные ключи и пароли не нужны.",
      ),
    ],
    [
      t(
        "What were “keys”, yu, kate, leo and shared-claude?",
        "Что означали «ключи», yu, kate, leo и shared-claude?",
      ),
      t(
        "These were manually assigned names in one administrator’s deployment. They are not accounts, credentials or built-in defaults. The normal interface now shows actual provider accounts. Optional instance summaries keep administrator-chosen display names.",
        "Это вручную заданные названия в одной серверной установке. Они не являются аккаунтами, секретами или стандартными значениями. Основной интерфейс теперь показывает аккаунты провайдеров. В необязательных сводках экземпляров остаются имена, выбранные администратором.",
      ),
    ],
    [
      t(
        "How many tokens does my subscription include?",
        "Сколько токенов входит в подписку?",
      ),
      t(
        "The provider usage API reports percentages, reset times and sometimes model-specific windows, not a fixed token capacity for 5 hours or a week. Capacity may depend on the plan, model and workload. The plugin does not invent token allowances or derive them from percentages. A routed OpenCode model uses its own provider's plan; OpenCode Go is a separate subscription.",
        "API расхода провайдера сообщает проценты, время сброса и иногда отдельные окна моделей, а не фиксированное число токенов на 5 часов или неделю. Объём может зависеть от плана, модели и нагрузки. Плагин не придумывает лимиты в токенах и не вычисляет их из процентов. Модель через OpenCode использует тариф своего провайдера; OpenCode Go — отдельная подписка.",
      ),
    ],
    [
      t(
        "Automatic and manual context compaction",
        "Автоматическое и ручное сжатие контекста",
      ),
      t(
        "Use Compact context in the thread header, or choose automatic compaction in Settings. It triggers at 100% of the configured per-thread context stop threshold. The original queued input stays in BB and is retried after compaction. Failed automatic compaction is not retried in a paid loop; retry manually. Native compaction consumes usage and does not restore subscription quota. Paused Codex Goals stay paused.",
        "Нажмите «Сжать контекст» в шапке треда или выберите автоматическое сжатие в настройках. Оно срабатывает на 100% настроенного порога остановки контекста отдельного треда. Исходное сообщение сохраняется в очереди BB и повторяется после сжатия. Неудачное автосжатие не повторяется в платном цикле; повторите вручную. Сжатие расходует лимит и не восстанавливает подписку. Приостановленные Codex Goal остаются на паузе.",
      ),
    ],
    [
      t("Subscription windows and reset time", "Окна подписки и время сброса"),
      t(
        "The 5-hour and weekly meters show actual provider usage. Each window has its own reset time, shown in your device time zone. Windows are not added together. Unknown is not 0%. Measurements older than 5 minutes do not trigger quota stops. Refresh uses the provider cache and respects its rate limits.",
        "Полосы на 5 часов и неделю показывают расход провайдера. У каждого окна своё время сброса, показанное в часовом поясе устройства. Окна не складываются. Нет данных — не 0%. Данные старше 5 минут не вызывают остановку по подписке. Обновление использует кэш провайдера и соблюдает ограничения частоты.",
      ),
    ],
    [
      t(
        "Context and recommended thresholds",
        "Контекст и рекомендуемые пороги",
      ),
      t(
        "Context is the latest measured or estimated size of a conversation. ≈ marks estimates. Defaults: warn at 80,000 and stop at 100,000 tokens. These are conservative plugin defaults, not the model’s context window. Adjust to your model. Start a new thread for an unrelated task. Compaction reduces context but does not refund usage.",
        "Контекст — последний измеренный или оценочный размер диалога. ≈ обозначает оценку. По умолчанию: предупреждение 80 000, остановка 100 000 токенов. Это консервативные настройки плагина, а не окно модели. Подберите под модель. Для новой задачи создавайте новый тред. Сжатие уменьшает контекст, но не возвращает потраченный лимит.",
      ),
    ],
    [
      t("Input, cache, output and thinking", "Вход, кэш, выход и thinking"),
      t(
        "Input means uncached input. Cache write and read are separate. Output already includes reasoning/thinking where reported: it is not added twice. Codex cached input is subtracted from total input. Token totals and provider subscription percentages are different measurements.",
        "Вход — входные токены без кэша. Запись и чтение кэша считаются отдельно. Выход уже включает reasoning/thinking, если провайдер его сообщает: повторно он не прибавляется. В Codex чтение кэша вычитается из общего входа. Суммы токенов и проценты подписки — разные измерения.",
      ),
    ],
    [
      t(
        "Daily budget, calls and zero values",
        "Суточный бюджет, обращения и нули",
      ),
      t(
        "The rolling 24-hour budget includes input, cache and output per provider on this BB instance. A call is a metered model response, not a chat message or tool action. Codex uses unique usage increments. Daily and session limits default to 0 (off). Zero disables each individual threshold. Warning must be lower than stop.",
        "Скользящий бюджет за 24 часа включает вход, кэш и выход по провайдеру в этом BB. Обращение — учтённый ответ модели, не сообщение чата и не действие инструмента. Codex считает уникальные приращения расхода. Суточные и сессионные лимиты по умолчанию 0 (выкл.). Ноль отключает отдельный порог. Предупреждение должно быть ниже остановки.",
      ),
    ],
    [
      t(
        "How does stopping work for Claude and Codex?",
        "Как работает остановка Claude и Codex?",
      ),
      t(
        "The plugin rejects new BB dispatches and checks running threads about every 5 seconds. Claude also has a local between-tools hook. Codex has BB-level checks; stopping a Goal pauses it. In-flight requests may complete. External CLI agents outside BB are not stopped by BB checks. This is not a guaranteed billing cap.",
        "Плагин блокирует новые запросы BB и проверяет запущенные треды примерно раз в 5 секунд. Для Claude есть дополнительный локальный hook между инструментами. Codex проверяется через BB; остановка Goal ставит цель на паузу. Уже отправленные запросы могут завершиться. Проверки BB не останавливают внешние CLI-агенты вне BB. Это не гарантированный предел расходов.",
      ),
    ],
    [
      t(
        "Multiple accounts, instances and thread attribution",
        "Несколько аккаунтов, экземпляров и привязка тредов",
      ),
      t(
        "Accounts come from the provider’s resource inventory. Names and emails are never used to merge quota identities. Historical tokens are attributed to local sessions/threads, not assumed to belong to the currently signed-in account. With multiple accounts of one provider, ambiguous quota routing cannot stop the wrong account. BB child threads are separate; native Claude subagents belong to their root session. Unmatched calls stay in an explicit unmapped total.",
        "Аккаунты получены из реестра ресурсов провайдера. Имена и email не используются для объединения лимитов. Исторические токены привязаны к локальным сессиям и тредам; они не приписываются текущему аккаунту автоматически. При нескольких аккаунтах одного провайдера неоднозначная привязка не должна останавливать чужой аккаунт. Дочерние треды BB отдельные; нативные субагенты Claude относятся к корневой сессии. Не найденные привязки показаны отдельно.",
      ),
    ],
    [
      t(
        "Provider directories and privacy",
        "Каталоги провайдеров и приватность",
      ),
      t(
        "Automatic detection uses CLAUDE_CONFIG_DIR or ~/.claude, and CODEX_HOME or ~/.codex. Only override absolute paths for custom installations. The plugin retains token counts and session/thread metadata, not prompt or tool bodies. Provider-owned usage APIs handle authentication; credentials are not sent to the frontend. No plugin analytics are collected.",
        "Автоопределение использует CLAUDE_CONFIG_DIR или ~/.claude и CODEX_HOME или ~/.codex. Абсолютный путь нужен только для нестандартной установки. Плагин хранит счётчики и метаданные сессий/тредов, а не тексты промптов и инструментов. Авторизацию обрабатывает API провайдера; секреты не передаются в интерфейс. Собственной аналитики плагин не собирает.",
      ),
    ],
    [
      t(
        "Why is “Use a reset” only in the preview?",
        "Почему «Использовать сброс» только в предпросмотре?",
      ),
      t(
        "The current public provider usage API exposes percentages and reset times, but no reset inventory or reset action. The preview demonstrates the requested design with a disabled demo button. Live widgets never invent reset availability.",
        "Текущий публичный API расхода провайдера сообщает проценты и время сброса, но не число доступных сбросов или действие сброса. Предпросмотр показывает дизайн с неактивной демонстрационной кнопкой. Рабочие виджеты не выдумывают доступность сбросов.",
      ),
    ],
  ];
}
export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderRow({
    id: "limit-progress",
    order: 40,
    component: ThreadProgress,
  });
  app.contentScripts.register({
    id: "compact-footer",
    mount: ({ signal }) => mountFooterIndicator(signal),
  });
  app.slots.experimental_appOverlay({
    id: "footer-reading",
    component: FooterIndicator,
  });
  app.slots.navPanel({
    id: "usage",
    title: "Token Limiter",
    icon: "Gauge",
    path: "token-limiter",
    component: UsageGuard,
  });
  app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "usage",
    label: footerLabel,
    icon: "Gauge",
    component: Footer,
  });
});
