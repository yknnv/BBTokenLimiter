import * as React from "react";
import { useEffect, useState } from "react";
import {
  useRpc,
  useBbNavigate,
  type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { LimitProgress } from "./progress";
import { text, type Lang } from "./widgets";
export function ThreadProgress({ threadId }: ExperimentalThreadHeaderRowProps) {
  const rpc = useRpc<typeof rpcContract>(),
    navigate = useBbNavigate();
  const [data, setData] = useState<any>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const v = await rpc.call("threadProgress", { threadId });
        if (active) {
          setData(v);
          setError("");
        }
      } catch {
        if (active) setError("unavailable");
      }
    };
    void load();
    const id = setInterval(() => void load(), 10000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [rpc, threadId]);
  if (!data && !error) return null;
  const lang: Lang = data?.language || "en";
  const t = (en: string, ru: string) => text(lang, en, ru);
  const n = (v: number) =>
    new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v);
  const limits: LimitProgress[] = data?.limits || [];
  const context = limits.find((l) => l.id === "context");
  const continueTask = async () => {
    setBusy(true);
    try {
      const v = await rpc.call("continueThread", { threadId });
      navigate.toThread(v.threadId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  const compact = async () => {
    setBusy(true);
    setError("");
    try {
      await rpc.call("compact", { threadId });
      setData((v: any) => ({ ...v, isCompacting: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  const setIgnore = async (ignore: boolean) => {
    setBusy(true);
    setError("");
    try {
      await rpc.call("ignoreQuota", { threadId, ignore });
      setData(await rpc.call("threadProgress", { threadId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  const when = (ms: number) =>
    new Intl.DateTimeFormat(lang, {
      weekday: ms - Date.now() > 86400000 ? "short" : undefined,
      hour: "2-digit",
      minute: "2-digit",
    }).format(ms);
  const details = () =>
    navigate.toPluginPanel("token-limiter", { subPath: "threads/" + threadId });
  if (!data)
    return (
      <div style={{ padding: "5px 12px", fontSize: 12 }}>
        {t(
          "Token Limiter: data unavailable",
          "Token Limiter: данные недоступны",
        )}
      </div>
    );
  return (
    <div
      className="tl-thread-progress"
      style={{
        padding: "6px 12px",
        font: "12px/1.5 system-ui",
        borderBottom: "1px solid var(--border)",
        color: "var(--foreground)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <strong>Token Limiter</strong>
        <span
          title={t(
            "Progress toward the configured stop threshold, not the model context window",
            "Достижение настроенного порога остановки, не окна модели",
          )}
        >
          {context
            ? t("Context: ", "Контекст: ") +
              n(context.percent) +
              "% · " +
              n(context.value) +
              " / " +
              n(context.limit)
            : t(
                "Context stop threshold off or measurement unavailable",
                "Порог контекста выключен или нет измерения",
              )}
        </span>
        {context && (
          <span
            style={{
              display: "inline-flex",
              width: 90,
              height: 5,
              borderRadius: 5,
              overflow: "hidden",
              background: "var(--muted,#353535)",
            }}
          >
            <span
              style={{
                width: Math.min(100, context.percent) + "%",
                background:
                  context.value >= context.limit
                    ? "#ed7080"
                    : context.warning && context.value >= context.warning
                      ? "#dfb743"
                      : "#67c6a3",
              }}
            />
          </span>
        )}
        <small>
          {!data.enabled
            ? t("disabled", "выключен")
            : data.enforce
              ? t("stop enabled", "остановка включена")
              : t("observe only", "наблюдение")}
        </small>
        <button
          style={{
            marginLeft: "auto",
            background: "transparent",
            border: 0,
            color: "inherit",
            cursor: "pointer",
          }}
          onClick={details}
        >
          {t("Details →", "Детализация →")}
        </button>
        {data.compactSupported && (
          <button
            disabled={busy || data.isCompacting}
            onClick={compact}
            title={t(
              "Summarize this conversation using the provider. Consumes usage; does not restore subscription quota.",
              "Создать резюме диалога средствами провайдера. Расходует лимит; не возвращает расход подписки.",
            )}
          >
            {data.isCompacting
              ? t("Compacting…", "Сжатие…")
              : t("Compact context", "Сжать контекст")}
          </button>
        )}
        {data.compaction?.error && (
          <small role="status">
            {lang !== "ru"
              ? data.compaction.error
              : data.compaction.error.includes("disabled")
                ? "Автосжатие выключено. При необходимости нажмите «Сжать контекст»."
                : data.compaction.error.includes("resume")
                  ? "Контекст сжат. Продолжите работу вручную, когда позволят лимиты."
                  : "Сжатие не подтверждено или прервано. Проверьте контекст; повторите кнопкой «Сжать контекст» либо создайте новый тред."}
          </small>
        )}
        {data.continuation?.target ? (
          <button onClick={() => navigate.toThread(data.continuation.target)}>
            {t("Open continuation", "Открыть продолжение")}
          </button>
        ) : context && context.percent >= 100 ? (
          <button onClick={() => void continueTask()} disabled={busy}>
            {busy
              ? t("Creating…", "Создание…")
              : t("Continue in a new thread", "Продолжить в новом треде")}
          </button>
        ) : null}
      </div>
      {data.enabled &&
        data.enforce &&
        (data.ignorable?.length > 0 || data.ignored?.length > 0) && (
          <div
            role="status"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
              paddingTop: 4,
            }}
          >
            {data.ignorable?.length > 0 && (
              <>
                <span style={{ color: "#ed7080" }}>
                  {t("Stopped by subscription: ", "Остановлено подпиской: ")}
                  {data.ignorable.map((q: any) => q.reason).join("; ")}
                </span>
                <button
                  disabled={busy}
                  onClick={() => void setIgnore(true)}
                  title={t(
                    "Let this thread keep running until each listed window resets. Other threads and other limits still apply; the provider may still refuse at 100%.",
                    "Разрешить этому треду работать до сброса перечисленных окон. Другие треды и остальные пороги не затрагиваются; при 100% провайдер может отказать сам.",
                  )}
                >
                  {t("Ignore until reset", "Игнорировать до сброса")} (
                  {when(
                    Math.max(
                      ...data.ignorable.map((q: any) => Date.parse(q.resetsAt)),
                    ),
                  )}
                  )
                </button>
              </>
            )}
            {data.ignored?.length > 0 && (
              <>
                <small>
                  {t("Ignored in this thread: ", "Игнорируется в этом треде: ")}
                  {data.ignored
                    .map(
                      (o: any) => o.key + t(" until ", " до ") + when(o.until),
                    )
                    .join("; ")}
                </small>
                <button disabled={busy} onClick={() => void setIgnore(false)}>
                  {t("Stop ignoring", "Снова учитывать")}
                </button>
              </>
            )}
          </div>
        )}
      {limits.length > 1 && (
        <details>
          <summary
            style={{ cursor: "pointer", color: "var(--muted-foreground)" }}
          >
            {t("All configured thresholds", "Все настроенные пороги")}
          </summary>
          <div style={{ display: "grid", gap: 5, paddingTop: 6 }}>
            {limits.map((l) => (
              <div key={l.id}>
                {l.label}: <strong>{n(l.percent)}%</strong>{" "}
                {t("of stop threshold", "порога остановки")} · {n(l.value)} /{" "}
                {n(l.limit)}
                {l.id.startsWith("quota:") ? "%" : ""}
                {l.scope === "account"
                  ? t(" · shared subscription", " · общая подписка")
                  : l.scope === "provider"
                    ? t(" · all provider threads", " · все треды провайдера")
                    : ""}
              </div>
            ))}
          </div>
        </details>
      )}
      {error && error !== "unavailable" && <p role="alert">{error}</p>}
    </div>
  );
}
