import * as React from "react";
import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { text, type Lang } from "./widgets";

type State = {
  available: boolean;
  running: number;
  configuration: {
    globalLimit: number | null;
    hostOverrides: { hostId: string; limit: number }[];
    hosts: {
      id: string;
      name: string;
      status: string;
      automaticLimit: number;
      effectiveLimit: number;
      override: number | null;
    }[];
  } | null;
};
/** Draft values are strings: "" means unlimited (global) or automatic (host). */
type Draft = { global: string; hosts: Record<string, string> };
const toDraft = (c: NonNullable<State["configuration"]>): Draft => ({
  global: c.globalLimit === null ? "" : String(c.globalLimit),
  hosts: Object.fromEntries(
    c.hosts.map((h) => [h.id, h.override === null ? "" : String(h.override)]),
  ),
});
const valid = (v: string) =>
  v === "" || (/^\d+$/.test(v) && Number(v) <= 10000);

/** Remote control for BB's built-in concurrency-limit plugin. */
export function ConcurrencyControl({
  lang,
  compact = false,
}: {
  lang: Lang;
  compact?: boolean;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const t = (en: string, ru: string) => text(lang, en, ru);
  const [state, setState] = useState<State | null>(null),
    [draft, setDraft] = useState<Draft | null>(null),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const v = (await rpc.call("concurrency", null)) as State;
      setState(v);
      return v;
    } catch {
      setError(
        t(
          "Could not load thread limits.",
          "Не удалось загрузить лимиты тредов.",
        ),
      );
      return null;
    }
  }, [rpc, lang]);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 10000);
    return () => clearInterval(id);
  }, [load]);
  useEffect(() => {
    if (state?.configuration && !dirty) setDraft(toDraft(state.configuration));
  }, [state, dirty]);
  if (!state) return null;
  if (!state.available || !state.configuration || !draft)
    return (
      <div className="tl-card tl-concurrency">
        <strong>{t("Concurrent threads", "Одновременные треды")}</strong>
        <p className="muted">
          {t(
            "BB's Concurrency limit plugin is unavailable. Enable it in BB → Plugins.",
            "Встроенный плагин Concurrency limit недоступен. Включите его в BB → Plugins.",
          )}
        </p>
      </div>
    );
  const config = state.configuration;
  const effective = Math.min(
    config.globalLimit ?? Infinity,
    ...config.hosts
      .filter((h) => h.status === "connected")
      .map((h) => h.effectiveLimit),
  );
  const ok = valid(draft.global) && Object.values(draft.hosts).every(valid);
  const edit = (next: Draft) => {
    setDraft(next);
    setDirty(true);
    setError("");
  };
  const step = (delta: number) => {
    const current = draft.global === "" ? state.running : Number(draft.global);
    edit({ ...draft, global: String(Math.max(0, current + delta)) });
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const v = (await rpc.call("setConcurrency", {
        globalLimit: draft.global === "" ? null : Number(draft.global),
        hostOverrides: Object.entries(draft.hosts)
          .filter(([, v]) => v !== "")
          .map(([hostId, v]) => ({ hostId, limit: Number(v) })),
      })) as State;
      setState(v);
      setDirty(false);
      if (v.configuration) setDraft(toDraft(v.configuration));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };
  const lowerHost = config.hosts.find(
    (h) =>
      h.status === "connected" &&
      draft.global !== "" &&
      (draft.hosts[h.id] === ""
        ? h.automaticLimit
        : Number(draft.hosts[h.id])) < Number(draft.global),
  );
  return (
    <div className="tl-card tl-concurrency">
      <div className="tl-row">
        <strong>{t("Concurrent threads", "Одновременные треды")}</strong>
        <small>
          {t("Running: ", "Выполняется: ")}
          {state.running}
          {Number.isFinite(effective) ? " / " + effective : ""}
        </small>
      </div>
      {!compact && (
        <p className="muted">
          {t(
            "How many threads BB runs at once. Extra messages wait in a queue; nothing is cancelled. The effective limit is the lower of the overall and machine limits. 0 pauses new work.",
            "Сколько тредов BB выполняет одновременно. Лишние сообщения ждут в очереди, ничего не отменяется. Действует меньший из общего лимита и лимита машины. 0 приостанавливает новую работу.",
          )}
        </p>
      )}
      <div className="tl-concurrency-row">
        <span>{t("Overall", "Всего")}</span>
        <button
          type="button"
          aria-label={t("Decrease", "Меньше")}
          disabled={busy || draft.global === "0"}
          onClick={() => step(-1)}
        >
          −
        </button>
        <input
          aria-label={t(
            "Overall concurrent thread limit",
            "Общий лимит одновременных тредов",
          )}
          inputMode="numeric"
          placeholder={t("unlimited", "без ограничения")}
          value={draft.global}
          onChange={(e) => edit({ ...draft, global: e.target.value.trim() })}
        />
        <button
          type="button"
          aria-label={t("Increase", "Больше")}
          disabled={busy}
          onClick={() => step(1)}
        >
          +
        </button>
        {draft.global !== "" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => edit({ ...draft, global: "" })}
          >
            ∞
          </button>
        )}
      </div>
      {config.hosts.map((h) => (
        <div className="tl-concurrency-row" key={h.id}>
          <span title={h.id}>
            {h.name || h.id}
            {h.status !== "connected" ? t(" · offline", " · не в сети") : ""}
          </span>
          <input
            aria-label={
              t("Machine limit: ", "Лимит машины: ") + (h.name || h.id)
            }
            inputMode="numeric"
            placeholder={t("auto", "авто") + ` (${h.automaticLimit})`}
            value={draft.hosts[h.id] ?? ""}
            onChange={(e) =>
              edit({
                ...draft,
                hosts: { ...draft.hosts, [h.id]: e.target.value.trim() },
              })
            }
          />
          {draft.hosts[h.id] !== "" && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                edit({ ...draft, hosts: { ...draft.hosts, [h.id]: "" } })
              }
            >
              {t("auto", "авто")}
            </button>
          )}
        </div>
      ))}
      {lowerHost && (
        <small>
          {t(
            `Machine ${lowerHost.name || lowerHost.id} allows fewer threads; raise its limit too.`,
            `Машина ${lowerHost.name || lowerHost.id} разрешает меньше тредов — поднимите и её лимит.`,
          )}
        </small>
      )}
      {!ok && (
        <small role="alert">
          {t(
            "Use whole numbers 0–10000 or leave empty.",
            "Целое число 0–10000 или пусто.",
          )}
        </small>
      )}
      {dirty && (
        <div className="tl-concurrency-row">
          <button
            type="button"
            disabled={busy || !ok}
            onClick={() => void save()}
          >
            {busy ? t("Saving…", "Сохранение…") : t("Apply", "Применить")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setDirty(false);
              setDraft(toDraft(config));
            }}
          >
            {t("Cancel", "Отмена")}
          </button>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
