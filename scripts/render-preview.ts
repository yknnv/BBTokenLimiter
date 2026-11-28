import { JSDOM } from "jsdom";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaults } from "../domain";
import { demoAccounts } from "../widgets";
const output = process.argv[2];
if (!output) throw new Error("Pass an output directory");
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
});
for (const key of ["window", "document", "navigator", "HTMLElement", "Node"])
  Object.defineProperty(globalThis, key, {
    value: (dom.window as any)[key],
    configurable: true,
  });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const { loadPluginApp, renderSlot } =
  await import("@get-bb/plugin-sdk/testing/app");
const { fireEvent, act } = await import("@testing-library/react");
const app = await loadPluginApp(() => import("../app"));
const data: any = {
  policy: { ...defaults, language: "ru" },
  accounts: demoAccounts(),
  daily: {
    calls: 148,
    input: 624000,
    write: 96000,
    read: 980000,
    output: 42000,
  },
  active: [],
  history: Array.from({ length: 7 }, (_, i) =>
    ["claude-code", "codex"].map((provider, j) => ({
      provider,
      hour: Math.floor(Date.now() / 86400000) * 86400000 - (6 - i) * 86400000,
      input: 150000 + ((i * 37171 + j * 18529) % 320000),
      write: 30000,
      read: 200000 + i * 29000,
      output: 11000 + i * 2000,
    })),
  ).flat(),
  shared: [],
  journal: [],
  sessions: [],
  threadStats: { rows: [], unmapped: { calls: 0 }, pending: 0 },
};
await mkdir(output, { recursive: true });
const slot = renderSlot(
  app.navPanels[0],
  { subPath: "" },
  {
    rpc: {
      dashboard: () => data,
      configure: (p: any) => {
        data.policy = p;
        return p;
      },
      refresh: () => ({ ok: true }),
    },
  },
);
try {
  await slot.findByRole("button", { name: "Предпросмотр", exact: true });
  const views = [
    ["overview", "Обзор"],
    ["settings", "Настройки"],
    ["preview", "Предпросмотр"],
    ["help", "Справка"],
  ];
  const pages = [];
  for (const [id, label] of views) {
    fireEvent.click(slot.getByRole("button", { name: label, exact: true }));
    await act(async () => {});
    for (const el of dom.window.document.querySelectorAll("input")) {
      el.setAttribute("value", el.value);
      if (el.checked) el.setAttribute("checked", "");
      else el.removeAttribute("checked");
    }
    for (const el of dom.window.document.querySelectorAll("select"))
      for (const option of el.options) {
        if (option.value === el.value) option.setAttribute("selected", "");
        else option.removeAttribute("selected");
      }
    let html = dom.window.document.body.innerHTML;
    // Provider icons are host-rendered in BB; the test runtime only emits placeholders.
    html = html.replace(
      /<span data-provider-kind="agent" data-provider-id="([^"]+)"[^>]*><\/span>/g,
      (_, p) =>
        `<span style="font-size:26px;color:${p === "codex" ? "#d5d9de" : "#da977c"}">${p === "codex" ? "⬡" : "✳"}</span>`,
    );
    html = html.replace(
      /<nav class="tl-nav"[^>]*>[\s\S]*?<\/nav>/,
      '<nav class="tl-nav">' +
        views
          .map(
            ([view, name]) =>
              `<a href="${view}.html" style="color:inherit;text-decoration:none;padding:8px 13px;border-radius:8px;background:${view === id ? "#2d293e" : "transparent"}">${name}</a>`,
          )
          .join("") +
        "</nav>",
    );
    const full = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Token Limiter — ${label}</title><style>html{color-scheme:dark}html,body{height:100%;overflow:hidden}body>div{height:100%;display:flex;flex-direction:column;overflow:hidden}body{margin:0;background:#111315;--background:#111315;--card:#191c20;--foreground:#edf0f4;--muted-foreground:#9ca4b0;--border:#30353e}</style>${html}</html>`;
    await writeFile(join(output, id + ".html"), full);
    pages.push(id + ".html");
  }
  console.log(JSON.stringify({ output, pages }));
} finally {
  slot.lifecycle.unmount();
  dom.window.close();
}
