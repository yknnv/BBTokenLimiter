import * as React from "react";
import { experimental_ProviderIcon } from "@get-bb/plugin-sdk/app";
import { providerTitle } from "./providers";
import type { Account } from "./accounts";
export type Lang = "en" | "ru";
export const text = (lang: Lang, en: string, ru: string) =>
  lang === "ru" ? ru : en;
export const providerName = providerTitle;
export function windowLabel(w: Account["windows"][number], lang: Lang) {
  const base =
    w.kind === "five-hour"
      ? text(lang, "5-hour limit", "Лимит на 5 часов")
      : w.kind === "weekly"
        ? text(lang, "Weekly limit", "Недельный лимит")
        : w.kind === "daily"
          ? text(lang, "Daily limit", "Дневной лимит")
          : w.label;
  const generic =
    /^(current session|weekly limit|weekly|5[- ]?hour( limit)?|daily( limit)?|недельный лимит|5 часов)$/i.test(
      w.label,
    );
  const detail = w.model || (!generic && w.label !== base ? w.label : "");
  return detail ? base + " · " + detail : base;
}
export function Mark() {
  return (
    <svg className="tl-logo" viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <rect
        x="3"
        y="3"
        width="42"
        height="42"
        rx="13"
        fill="currentColor"
        opacity=".13"
      />
      <path
        d="M12 31a14 14 0 1 1 24 0"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="m24 25 8-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle cx="24" cy="26" r="3" fill="currentColor" />
      <path
        d="M18 36h12"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}
// JSX component names must start with an upper-case letter.
const ProviderIcon = experimental_ProviderIcon;
export function Icon({ provider }: { provider: string }) {
  return (
    <span className="tl-provider">
      <ProviderIcon providerKind="agent" provider={{ id: provider }} />
    </span>
  );
}
export function AccountWidget({
  account: a,
  lang,
  onRefresh,
  onClose,
  busy = false,
  demoResets,
}: {
  account: Account;
  lang: Lang;
  onRefresh?: () => void;
  onClose?: () => void;
  busy?: boolean;
  demoResets?: number;
}) {
  const t = (en: string, ru: string) => text(lang, en, ru);
  const stale =
    a.status !== "ok" || !a.observedAt || Date.now() - a.observedAt > 300000;
  const label = (w: Account["windows"][number]) => windowLabel(w, lang);
  return (
    <section
      className="tl-card tl-account"
      data-provider={a.provider}
      aria-label={
        providerName(a.provider) +
        " " +
        t("subscription usage", "расход подписки")
      }
    >
      <header className="tl-account-head">
        <Icon provider={a.provider} />
        <div>
          <h2>{providerName(a.provider)}</h2>
          <small>
            {a.email || a.label || t("Subscription usage", "Расход подписки")}
            {a.plan ? " · " + a.plan : ""}
          </small>
        </div>
        <div className="tl-actions">
          {onRefresh && (
            <button
              aria-label={
                t("Refresh", "Обновить") + " " + providerName(a.provider)
              }
              onClick={onRefresh}
              disabled={busy}
            >
              ↻
            </button>
          )}
          {onClose && (
            <button
              aria-label={t("Close widget", "Закрыть виджет")}
              onClick={onClose}
            >
              ×
            </button>
          )}
        </div>
      </header>
      {a.windows.length > 0 ? (
        <div className="tl-windows">
          {a.windows.map((w) => (
            <div
              className="tl-window"
              key={w.id}
              style={
                {
                  "--meter-color": stale
                    ? "#949ba7"
                    : w.usedPercent >= 95
                      ? "#f06a79"
                      : w.usedPercent >= 80
                        ? "#e5bd48"
                        : "#67c6a3",
                } as React.CSSProperties
              }
            >
              <div className="tl-row">
                <span>{label(w)}</span>
                <strong className="tl-percent">
                  {Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(
                    w.usedPercent,
                  )}
                  %
                </strong>
              </div>
              <div
                className="tl-meter"
                role="meter"
                aria-label={label(w)}
                aria-valuemin={0}
                aria-valuemax={Math.max(100, w.usedPercent)}
                aria-valuenow={w.usedPercent}
              >
                <span style={{ width: Math.min(100, w.usedPercent) + "%" }} />
              </div>
              <small>
                {t(
                  "Whole account · token allowance not published by the usage API",
                  "Весь аккаунт · API расхода не сообщает лимит в токенах",
                )}
              </small>
              <small>
                {w.resetsAt
                  ? t("Resets ", "Сброс ") +
                    new Date(w.resetsAt).toLocaleString(lang, {
                      weekday: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : t("Reset time unavailable", "Время сброса неизвестно")}
              </small>
            </div>
          ))}
        </div>
      ) : (
        <div className="tl-empty">
          {a.status === "unauthenticated" || a.status === "expired"
            ? t(
                "Sign in to this provider in BB → Providers.",
                "Войдите в провайдера в BB → Providers.",
              )
            : t(
                "Usage unavailable. This is not 0%.",
                "Данные недоступны. Это не 0%.",
              )}
        </div>
      )}
      {demoResets !== undefined && (
        <div className="tl-resets">
          <span>{t("Usage resets", "Сбросы лимита")}</span>
          <small>
            {demoResets}{" "}
            {t("resets available · demo", "сброса доступно · пример")}
          </small>
          <button disabled>
            {t(
              "Use a reset… (preview only)",
              "Использовать сброс… (предпросмотр)",
            )}
          </button>
        </div>
      )}
      <footer className="tl-account-foot">
        {stale
          ? t("No fresh measurement", "Нет свежего измерения")
          : t("Provider measurement", "Данные провайдера")}
        {a.observedAt
          ? " · " +
            new Date(a.observedAt).toLocaleTimeString(lang, {
              hour: "2-digit",
              minute: "2-digit",
            })
          : ""}
      </footer>
    </section>
  );
}
export function demoAccounts(): Account[] {
  return [
    {
      id: "preview-claude",
      provider: "claude-code",
      label: "Subscription usage",
      email: "alex@example.com",
      plan: "Max",
      status: "ok",
      observedAt: Date.now(),
      windows: [
        {
          id: "five",
          kind: "five-hour",
          label: "5-hour",
          usedPercent: 57,
          resetsAt: new Date(Date.now() + 7200000).toISOString(),
        },
        {
          id: "week",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 35,
          resetsAt: new Date(Date.now() + 172800000).toISOString(),
        },
        {
          id: "fable",
          kind: "weekly",
          label: "Fable",
          usedPercent: 53,
          resetsAt: new Date(Date.now() + 172800000).toISOString(),
        },
      ],
    },
    {
      id: "preview-codex",
      provider: "codex",
      label: "Subscription usage",
      email: "sam@example.com",
      plan: "Pro",
      status: "ok",
      observedAt: Date.now(),
      windows: [
        {
          id: "five",
          kind: "five-hour",
          label: "5-hour",
          usedPercent: 100,
          resetsAt: new Date(Date.now() + 3600000).toISOString(),
        },
        {
          id: "week",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 80,
          resetsAt: new Date(Date.now() + 259200000).toISOString(),
        },
      ],
    },
  ];
}
