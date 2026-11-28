import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type CSSProperties,
} from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { defaults, type Policy } from "./domain";
const n = (v: number) => (Number.isFinite(v) ? v.toLocaleString("ru") : "—");
const date = (v: string | number) => new Date(v).toLocaleString("ru");
const card: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 12,
  padding: 18,
  background: "var(--card)",
  minWidth: 0,
};
const button: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 7,
  padding: "8px 12px",
  background: "var(--secondary)",
  color: "var(--foreground)",
  cursor: "pointer",
};
const inputStyle: CSSProperties = {
  width: "100%",
  minHeight: 36,
  border: "1px solid var(--border)",
  borderRadius: 6,
  padding: "7px 10px",
  background: "var(--background)",
  color: "var(--foreground)",
};
function Meter({
  value,
  label,
  stale = false,
}: {
  value: number;
  label: string;
  stale?: boolean;
}) {
  return (
    <div style={{ margin: "12px 0" }}>
      <div
        style={{ display: "flex", justifyContent: "space-between", gap: 12 }}
      >
        <span>{label}</span>
        <strong>
          {n(value)}%{stale ? " · устарело" : ""}
        </strong>
      </div>
      <div
        style={{
          height: 7,
          background: "var(--muted)",
          borderRadius: 8,
          marginTop: 6,
        }}
      >
        <div
          style={{
            width: Math.min(value, 100) + "%",
            height: 7,
            borderRadius: 8,
            background:
              value >= 95 ? "#dc654f" : value >= 80 ? "#dbad3d" : "#57aa86",
          }}
        />
      </div>
    </div>
  );
}
function UsageGuard() {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<any>(null),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [tab, setTab] = useState("overview");
  const [threadFilter, setThreadFilter] = useState("");
  const [threadPeriod, setThreadPeriod] = useState<"day" | "all">("day");
  const [policy, setPolicy] = useState<Policy>({ ...defaults }),
    [dirty, setDirty] = useState(false),
    [message, setMessage] = useState("");
  const load = useCallback(async () => {
    try {
      const result = await rpc.call("dashboard");
      setData(result);
      setError("");
    } catch {
      setError(
        "Не удалось загрузить Token Limiter. Проверьте состояние плагина.",
      );
    }
  }, [rpc]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [load]);
  useEffect(() => {
    if (data && !dirty) setPolicy(data.policy);
  }, [data, dirty]);
  const change = <K extends keyof Policy>(key: K, value: Policy[K]) => {
    setPolicy((p) => ({ ...p, [key]: value }));
    setDirty(true);
    setMessage("");
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setPending(true);
    try {
      await rpc.call("configure", policy);
      setDirty(false);
      setMessage("Пороги сохранены и применены");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setPending(false);
    }
  };
  const refresh = async () => {
    setPending(true);
    try {
      await rpc.call("refresh");
      await load();
    } catch {
      setError("Не удалось обновить данные");
    } finally {
      setPending(false);
    }
  };
  return (
    <main
      style={{
        padding: "24px 18px",
        maxWidth: 1120,
        margin: "0 auto",
        color: "var(--foreground)",
        fontSize: 14,
        lineHeight: 1.5,
      }}
    >
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ fontSize: 25, fontWeight: 650, margin: 0 }}>
            Token Limiter
          </h1>
          <p style={{ color: "var(--muted-foreground)", margin: "5px 0" }}>
            Расход Claude Code и контроль порогов
          </p>
        </div>
        <button
          style={button}
          disabled={pending}
          onClick={() => void refresh()}
        >
          Обновить
        </button>
      </header>
      <nav
        aria-label="Разделы Token Limiter"
        style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "20px 0" }}
      >
        {[
          ["overview", "Обзор"],
          ["keys", "Ключи"],
          ["threads", "Треды"],
          ["sessions", "Сессии"],
          ["journal", "События"],
          ["settings", "Настройки"],
        ].map(([id, label]) => (
          <button
            key={id}
            style={{
              ...button,
              fontWeight: tab === id ? 700 : 400,
              background: tab === id ? "var(--accent)" : "transparent",
            }}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      {error && (
        <p role="alert" style={card}>
          {error}
        </p>
      )}
      {!data && !error && <p role="status">Загружаем статистику…</p>}
      {data && (
        <>
          {data.policyError && (
            <p role="alert">Ошибка настроек: {data.policyError}</p>
          )}
          <p style={{ color: "var(--muted-foreground)" }}>
            {data.policy.enabled
              ? data.policy.enforce
                ? "Контроль включён · остановка по порогам"
                : "Только наблюдение · остановка выключена"
              : "Контроль выключен"}{" "}
            · Ключ: <strong>{data.policy.keyLabel}</strong>
          </p>
          {data.scan.pending && (
            <p role="status">
              Импортируем историю. Пока импорт не закончен, суммы неполные.
            </p>
          )}
          {!!data.scan.failed && (
            <p role="status">
              Часть журналов не прочитана ({data.scan.failed}). Суммы могут быть
              неполными.
            </p>
          )}
          {tab === "overview" && (
            <>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit,minmax(250px,1fr))",
                  gap: 16,
                }}
              >
                <section style={card}>
                  <h2 style={{ margin: 0, fontSize: 17 }}>Подписка Claude</h2>
                  {data.quota.windows.length ? (
                    data.quota.windows.map((w: any) => (
                      <div key={w.name}>
                        <Meter
                          value={w.percent}
                          label={w.name}
                          stale={Date.now() - data.quota.checkedAt > 300000}
                        />
                        {w.resetsAt && <small>Сброс: {date(w.resetsAt)}</small>}
                      </div>
                    ))
                  ) : (
                    <p>{data.quota.status}</p>
                  )}
                  {data.quota.windows.length > 0 &&
                    data.quota.status !== "ok" && (
                      <p role="status">{data.quota.status}</p>
                    )}
                  <p style={{ color: "var(--muted-foreground)", fontSize: 12 }}>
                    Реальные значения провайдера. Общая подписка:{" "}
                    {data.policy.accountGroup}. Проценты разных ключей одного
                    аккаунта не складываются.
                  </p>
                  <small>
                    Проверено:{" "}
                    {data.quota.checkedAt ? date(data.quota.checkedAt) : "—"}
                  </small>
                </section>
                <section style={card}>
                  <h2 style={{ margin: 0, fontSize: 17 }}>
                    За последние 24 часа
                  </h2>
                  <p style={{ fontSize: 30, margin: "12px 0" }}>
                    {n(data.daily.calls)}{" "}
                    <span style={{ fontSize: 14 }}>обращений</span>
                  </p>
                  <dl>
                    {[
                      ["Новый вход", "input"],
                      ["Запись кэша", "write"],
                      ["Чтение кэша", "read"],
                      ["Выход, включая thinking", "output"],
                    ].map(([label, key]) => (
                      <div
                        key={key}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 10,
                          marginTop: 8,
                        }}
                      >
                        <dt>{label}</dt>
                        <dd
                          style={{
                            margin: 0,
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {n(data.daily[key])}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <small>
                    Включая нативных субагентов. Токены кэша учитываются
                    отдельно; сумма токенов не равна проценту подписки.
                  </small>
                </section>
              </div>
              <section style={{ ...card, marginTop: 16 }}>
                <h2 style={{ margin: 0, fontSize: 17 }}>
                  Работающие треды Claude
                </h2>
                {data.active.length ? (
                  data.active.map((t: any) => (
                    <div
                      key={t.threadId}
                      style={{
                        padding: "12px 0",
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      <strong>{t.title}</strong>
                      <div>
                        {t.threadId} · Контекст:{" "}
                        {t.context === null ? "неизвестно" : n(t.context)}
                      </div>
                      {t.decision.level !== "ok" && (
                        <p>{t.decision.reasons.join("; ")}</p>
                      )}
                    </div>
                  ))
                ) : (
                  <p>Сейчас нет работающих тредов Claude.</p>
                )}
              </section>
              <p style={{ color: "var(--muted-foreground)" }}>
                Остановка выполняется по последним доступным измерениям и между
                шагами. Уже отправленный запрос может завершиться. Это не
                гарантированный предел расходов подписки или счёта.
              </p>
            </>
          )}
          {tab === "keys" && (
            <section style={card}>
              <h2 style={{ marginTop: 0 }}>Ключи учёта</h2>
              <p>
                Ключ учёта — название источника, а не секретный API-ключ. У
                каждого экземпляра bb свои счётчики и настройки.
              </p>
              <div style={{ overflowX: "auto" }}>
                <table
                  style={{
                    width: "100%",
                    textAlign: "left",
                    borderSpacing: "10px 12px",
                  }}
                >
                  <thead>
                    <tr>
                      <th>Ключ</th>
                      <th>Группа подписки</th>
                      <th>Обращения / 24 ч</th>
                      <th>Выходные токены</th>
                      <th>Подписка</th>
                      <th>Обновлено</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      {
                        instanceId: data.instanceId,
                        keyLabel: data.policy.keyLabel,
                        accountGroup: data.policy.accountGroup,
                        daily: data.daily,
                        quota: data.quota,
                        updatedAt: data.scan.lastScan,
                      },
                      ...data.shared.filter(
                        (x: any) => x.instanceId !== data.instanceId,
                      ),
                    ].map((x: any) => (
                      <tr key={x.instanceId}>
                        <td>{x.keyLabel}</td>
                        <td>{x.accountGroup}</td>
                        <td>{n(x.daily?.calls)}</td>
                        <td>{n(x.daily?.output)}</td>
                        <td>
                          {x.quota?.windows?.length
                            ? x.quota.windows.map((w: any) => (
                                <div key={w.name}>
                                  {w.name}: {n(w.percent)}%
                                </div>
                              ))
                            : "Нет данных"}
                          {x.quota?.checkedAt &&
                          Date.now() - x.quota.checkedAt > 300000
                            ? " · устарело"
                            : ""}
                        </td>
                        <td>
                          {date(x.updatedAt)}
                          {Date.now() - x.updatedAt > 120000
                            ? " · устарело"
                            : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p style={{ color: "var(--muted-foreground)" }}>
                Другие экземпляры появятся после подключения администратором
                агрегатора сводок. Переписки и учётные данные между экземплярами
                не передаются.
              </p>
            </section>
          )}
          {tab === "threads" && (
            <section style={card}>
              <h2 style={{ marginTop: 0 }}>Статистика по тредам</h2>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <label>
                  Период
                  <select
                    aria-label="Период статистики"
                    style={inputStyle}
                    value={threadPeriod}
                    onChange={(e) =>
                      setThreadPeriod(e.target.value as "day" | "all")
                    }
                  >
                    <option value="day">24 часа</option>
                    <option value="all">Всё время</option>
                  </select>
                </label>
                <label>
                  Найти тред
                  <input
                    style={inputStyle}
                    value={threadFilter}
                    onChange={(e) => setThreadFilter(e.target.value)}
                  />
                </label>
              </div>
              {data.threadStats?.pending > 0 && (
                <p role="status">
                  Связываем сессии с тредами: осталось{" "}
                  {n(data.threadStats.pending)}.
                </p>
              )}
              {data.threadStats?.error && (
                <p role="status">{data.threadStats.error}</p>
              )}
              <p>
                Нативные субагенты включены в свой тред. Дочерние треды bb
                показаны отдельно. Токены включают чтение кэша и не равны
                проценту подписки.
              </p>
              <div style={{ overflowX: "auto" }}>
                <table
                  style={{
                    width: "100%",
                    textAlign: "left",
                    borderSpacing: "10px 12px",
                  }}
                >
                  <thead>
                    <tr>
                      <th>Тред</th>
                      <th>Обращения</th>
                      <th>Всего токенов</th>
                      <th>Выход</th>
                      <th>Контекст (последний снимок)</th>
                      <th>Последний вызов</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.threadStats?.rows || [])
                      .filter((t: any) =>
                        (t.title + " " + t.id)
                          .toLowerCase()
                          .includes(threadFilter.toLowerCase()),
                      )
                      .sort((a: any, b: any) =>
                        threadPeriod === "day"
                          ? b.dayTotal - a.dayTotal
                          : b.total - a.total,
                      )
                      .map((t: any) => (
                        <tr key={t.id}>
                          <td style={{ maxWidth: 360 }}>
                            <strong>{t.title}</strong>
                            <div>
                              <small>
                                {t.id} · {t.status}
                                {t.archived ? " · архив" : ""}
                              </small>
                            </div>
                            {t.parent && <small>Родитель: {t.parent}</small>}
                            <details>
                              <summary>Вход, кэш и модели · всё время</summary>
                              <div>
                                Вход: {n(t.input)} · запись кэша: {n(t.write)} ·
                                чтение кэша: {n(t.read)} · выход: {n(t.output)}
                              </div>
                              <div>
                                Вызовов нативных субагентов: {n(t.nativeCalls)}
                              </div>
                              <small>{t.models || "—"}</small>
                            </details>
                          </td>
                          <td>
                            {n(threadPeriod === "day" ? t.dayCalls : t.calls)}
                          </td>
                          <td>
                            {n(threadPeriod === "day" ? t.dayTotal : t.total)}
                          </td>
                          <td>
                            {n(threadPeriod === "day" ? t.dayOutput : t.output)}
                          </td>
                          <td>
                            {t.context === null ? "Неизвестно" : n(t.context)}
                            {t.estimated ? " · оценка" : ""}
                          </td>
                          <td>{t.lastAt ? date(t.lastAt) : "—"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <p style={{ color: "var(--muted-foreground)" }}>
                Показано до 200 тредов. Не удалось связать с тредами:{" "}
                {n(data.threadStats?.unmapped?.calls || 0)} обращений (
                {n(data.threadStats?.unmapped?.total || 0)} токенов). Они
                остаются в общей статистике и вкладке «Сессии».
              </p>
            </section>
          )}
          {tab === "sessions" && (
            <section style={card}>
              <h2 style={{ marginTop: 0 }}>Сессии за 24 часа</h2>
              <p>Одна сессия включает обращения её нативных субагентов.</p>
              <div style={{ overflowX: "auto" }}>
                <table
                  style={{
                    textAlign: "left",
                    width: "100%",
                    borderSpacing: "10px 12px",
                  }}
                >
                  <thead>
                    <tr>
                      <th>Проект / сессия</th>
                      <th>Обращения</th>
                      <th>Субагенты: обращения</th>
                      <th>Выход</th>
                      <th>Кэш: чтение</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sessions.map((s: any) => (
                      <tr key={s.session}>
                        <td>
                          <div
                            style={{ maxWidth: 380, overflowWrap: "anywhere" }}
                          >
                            {s.project}
                          </div>
                          <small>{s.session}</small>
                        </td>
                        <td>{n(s.calls)}</td>
                        <td>{n(s.nativeCalls)}</td>
                        <td>{n(s.output)}</td>
                        <td>{n(s.read)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {tab === "journal" && (
            <section style={card}>
              <h2 style={{ marginTop: 0 }}>Предупреждения и остановки</h2>
              {data.journal.length ? (
                data.journal.map((e: any) => (
                  <div
                    key={e.id}
                    style={{
                      borderBottom: "1px solid var(--border)",
                      padding: "12px 0",
                    }}
                  >
                    <small>
                      {date(e.timestamp)} ·{" "}
                      {e.level === "stopped"
                        ? "Остановка подтверждена"
                        : e.level === "stop-requested"
                          ? "Остановка ещё не подтверждена"
                          : e.level === "stop"
                            ? "Порог остановки"
                            : "Предупреждение"}
                    </small>
                    <p style={{ margin: "4px 0" }}>{e.reason}</p>
                    {e.thread && <code>{e.thread}</code>}
                  </div>
                ))
              ) : (
                <p>Событий пока нет.</p>
              )}
            </section>
          )}
          {tab === "settings" && (
            <form style={card} onSubmit={(e) => void save(e)}>
              <h2 style={{ marginTop: 0 }}>Настройки</h2>
              <p>
                0 отключает соответствующий порог. Предупреждение должно быть
                ниже остановки.
              </p>
              <label style={{ display: "block", margin: "12px 0" }}>
                <input
                  type="checkbox"
                  checked={policy.enabled}
                  onChange={(e) => change("enabled", e.target.checked)}
                />{" "}
                Включить контроль
              </label>
              <label style={{ display: "block", margin: "12px 0" }}>
                <input
                  type="checkbox"
                  checked={policy.enforce}
                  onChange={(e) => change("enforce", e.target.checked)}
                />{" "}
                Останавливать агента и блокировать новые сообщения при
                превышении
              </label>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))",
                  gap: 16,
                }}
              >
                <label>
                  Каталог Claude (пусто — автоматически)
                  <input
                    style={inputStyle}
                    value={policy.claudeConfigDir}
                    onChange={(e) => change("claudeConfigDir", e.target.value)}
                  />
                </label>
                <label>
                  Название ключа учёта
                  <input
                    style={inputStyle}
                    maxLength={60}
                    value={policy.keyLabel}
                    onChange={(e) => change("keyLabel", e.target.value)}
                  />
                </label>
                <label>
                  Группа подписки
                  <input
                    style={inputStyle}
                    maxLength={80}
                    value={policy.accountGroup}
                    onChange={(e) => change("accountGroup", e.target.value)}
                  />
                </label>
                {(
                  [
                    ["contextWarn", "Контекст: предупреждение, токены"],
                    ["contextStop", "Контекст: остановка, токены"],
                    ["quotaWarn", "Подписка: предупреждение, %"],
                    ["quotaStop", "Подписка: остановка, %"],
                    ["dailyWarn", "Расход за 24 ч: предупреждение, токены"],
                    ["dailyStop", "Расход за 24 ч: остановка, токены"],
                    ["sessionCallsStop", "Обращений в сессии: остановка"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      style={inputStyle}
                      type="number"
                      min={0}
                      max={key.startsWith("quota") ? 100 : 1e12}
                      step={1}
                      required
                      value={policy[key]}
                      onChange={(e) =>
                        change(
                          key,
                          e.target.value === "" ? 0 : Number(e.target.value),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              <p>
                Бюджет токенов за 24 часа считает вход, запись и чтение кэша,
                выход. Это локальный бюджет, не эквивалент лимита подписки.
              </p>
              <p>
                Проверка внутри Claude: {data.hookStatus}. Неизвестный процент
                подписки не считается нулевым и не блокирует работу по этому
                показателю.
              </p>
              <button style={button} type="submit" disabled={pending || !dirty}>
                {pending ? "Сохраняем…" : "Сохранить пороги"}
              </button>
              {message && <p role="status">{message}</p>}
            </form>
          )}
        </>
      )}
    </main>
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "usage",
    title: "Token Limiter",
    icon: "Shield",
    path: "token-limiter",
    component: UsageGuard,
  });
});
