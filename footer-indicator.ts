import { providerTitle } from "./providers";
import type { Account } from "./accounts";
export const footerLabel = "Token Limiter usage";
export type FooterReading = {
  accounts: Account[];
  language: "en" | "ru";
  busy: boolean;
  error: boolean;
};
let reading: FooterReading = {
  accounts: [],
  language: "en",
  busy: false,
  error: false,
};
let refresh: () => void = () => {};
const listeners = new Set<() => void>();
export function publishFooter(next: FooterReading, onRefresh: () => void) {
  reading = next;
  refresh = onRefresh;
  for (const listener of listeners) listener();
}
export function resetFooter() {
  publishFooter(
    { accounts: [], language: "en", busy: false, error: false },
    () => {},
  );
}
export function compactUsage(value: FooterReading, now = Date.now()) {
  const ru = value.language === "ru";
  const rows = value.accounts.map((a) => ({
    a,
    percent:
      a.status === "ok" && a.observedAt && now - a.observedAt < 300000
        ? Math.max(
            -1,
            ...a.windows
              .filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now)
              .map((w) => w.usedPercent),
          )
        : -1,
  }));
  const highest = value.error
    ? -1
    : Math.max(-1, ...rows.map((r) => r.percent));
  const percent =
    highest < 0
      ? "—"
      : new Intl.NumberFormat(value.language, {
          maximumFractionDigits: 0,
        }).format(highest) + "%";
  const details = rows
    .map(
      ({ a, percent: p }) =>
        providerTitle(a.provider) +
        ": " +
        (p < 0 ? "—" : p + "%") +
        (p >= 0
          ? " · " +
            a.windows
              .filter(
                (w) =>
                  (!w.resetsAt || Date.parse(w.resetsAt) > now) &&
                  w.usedPercent === p,
              )
              .map((w) => w.label)
              .join(", ")
          : ""),
    )
    .join(" · ");
  return {
    percent,
    additional: Math.max(0, value.accounts.length - 1),
    color:
      highest >= 95
        ? "#ed7080"
        : highest >= 80
          ? "#dfb743"
          : highest >= 0
            ? "var(--muted-foreground,#9ca4b0)"
            : "var(--muted-foreground,#9ca4b0)",
    title:
      (ru
        ? "Наибольший актуальный расход подписки"
        : "Highest current subscription usage") +
      (details ? " · " + details : " · " + (ru ? "Нет данных" : "No data")),
  };
}
/** Decorates only this plugin's managed button. The native disclosure owns clicks/focus. */
export function mountFooterIndicator(
  signal: AbortSignal,
  doc: Document = document,
) {
  let button: HTMLButtonElement | null = null;
  let disposed = false;
  let undo = () => {};
  const badge = doc.createElement("span");
  badge.dataset.tokenLimiterBadge = "";
  const extra = doc.createElement("span");
  extra.dataset.tokenLimiterAdditional = "";
  for (const el of [badge, extra]) {
    el.style.fontSize = "12px";
    el.style.fontWeight = "600";
    el.style.whiteSpace = "nowrap";
    el.style.pointerEvents = "none";
  }
  extra.style.opacity = ".7";
  const style = doc.createElement("style");
  style.textContent =
    "[data-token-limiter-refresh]:hover{background:var(--accent,#30353e)!important}[data-token-limiter-refresh]:focus-visible{outline:2px solid #9b8bff;outline-offset:2px}";
  doc.head.append(style);
  const reload = doc.createElement("button");
  reload.type = "button";
  reload.dataset.tokenLimiterRefresh = "";
  reload.textContent = "↻";
  reload.style.cssText =
    "display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;vertical-align:middle;line-height:1;width:26px;height:26px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--muted-foreground,#9ca4b0);font-size:17px;cursor:pointer";
  const onClick = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!reading.busy) refresh();
  };
  reload.addEventListener("click", onClick);
  const update = () => {
    if (disposed) return;
    const found = doc.querySelector<HTMLButtonElement>(
      'button[aria-label="' + footerLabel + '"]',
    );
    if (found !== button) {
      undo();
      button = found;
      undo = () => {};
      if (button) {
        const target = button;
        const props = {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          verticalAlign: "middle",
          lineHeight: "1",
          width: "auto",
          maxWidth: "none",
          paddingLeft: "7px",
          paddingRight: "7px",
          gap: "6px",
          flexShrink: "0",
        } as const;
        const old = new Map(
          Object.keys(props).map((k) => [k, (target.style as any)[k]]),
        );
        // BB's tooltip wrapper is a block by default. Keep both owned controls
        // in one flex row instead of letting the refresh button wrap below.
        const wrapper = target.closest<HTMLElement>("[data-footer-item]");
        const wrapperProps = {
          display: "inline-flex",
          alignItems: "center",
          flexWrap: "nowrap",
          whiteSpace: "nowrap",
          gap: "2px",
          verticalAlign: "middle",
        } as const;
        const wrapperOld = new Map(
          Object.keys(wrapperProps).map((k) => [
            k,
            wrapper ? (wrapper.style as any)[k] : "",
          ]),
        );
        if (wrapper && wrapper !== target)
          for (const [key, value] of Object.entries(wrapperProps))
            (wrapper.style as any)[key] = value;
        const previousTitle = target.getAttribute("title");
        const previousDescription = target.getAttribute("aria-description");
        for (const [key, value] of Object.entries(props))
          (target.style as any)[key] = value;
        undo = () => {
          badge.remove();
          extra.remove();
          reload.remove();
          for (const [key, value] of Object.entries(props))
            if ((target.style as any)[key] === value)
              (target.style as any)[key] = old.get(key) || "";
          if (wrapper && wrapper !== target)
            for (const [key, value] of Object.entries(wrapperProps))
              if ((wrapper.style as any)[key] === value)
                (wrapper.style as any)[key] = wrapperOld.get(key) || "";
          if (previousTitle === null) target.removeAttribute("title");
          else target.setAttribute("title", previousTitle);
          if (previousDescription === null)
            target.removeAttribute("aria-description");
          else target.setAttribute("aria-description", previousDescription);
        };
      }
    }
    if (!button) return;
    const value = compactUsage(reading);
    if (badge.textContent !== value.percent) badge.textContent = value.percent;
    const count = value.additional ? "+" + value.additional : "";
    if (extra.textContent !== count) extra.textContent = count;
    if (badge.style.color !== value.color) badge.style.color = value.color;
    if (button.getAttribute("title") !== value.title)
      button.setAttribute("title", value.title);
    if (button.getAttribute("aria-description") !== value.title)
      button.setAttribute("aria-description", value.title);
    const refreshLabel =
      reading.language === "ru"
        ? "Обновить расход Token Limiter"
        : "Refresh Token Limiter usage";
    if (reload.getAttribute("aria-label") !== refreshLabel)
      reload.setAttribute("aria-label", refreshLabel);
    reload.title = refreshLabel;
    reload.disabled = reading.busy;
    reload.style.opacity = reading.busy ? ".45" : "1";
    if (badge.parentNode !== button) button.append(badge);
    if (extra.parentNode !== button) button.append(extra);
    if (button.nextSibling !== reload) button.after(reload);
  };
  const observer = new MutationObserver(update);
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  listeners.add(update);
  update();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    style.remove();
    listeners.delete(update);
    reload.removeEventListener("click", onClick);
    undo();
    signal.removeEventListener("abort", dispose);
  };
  signal.addEventListener("abort", dispose, { once: true });
  if (signal.aborted) dispose();
  return dispose;
}
