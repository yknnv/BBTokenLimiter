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
  accounts: [
    {
      id: "opencode-demo",
      provider: "acp-opencode",
      label: "opencode",
      email: null,
      plan: null,
      status: "unauthenticated",
      observedAt: null,
      windows: [],
    },
    ...demoAccounts(),
  ],
  scan: { failed: 2, pending: false },
  daily: {
    calls: 148,
    input: 624000,
    write: 96000,
    read: 980000,
    output: 42000,
  },
  active: [],
  history: Array.from({ length: 7 }, (_, i) =>
    ["claude-code", "codex", "acp-opencode"].map((provider, j) => ({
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
  threadStats: {
    rows: [
      {
        id: "thr_demoa",
        title: "Обновить страницу проекта",
        provider: "claude-code",
        calls: 52,
        dayCalls: 12,
        total: 2500000,
        dayTotal: 230000,
        output: 32000,
        dayOutput: 12000,
        context: 124000,
        estimated: true,
        models: "claude-example",
      },
      {
        id: "thr_demob",
        title: "Проверить выпуск",
        provider: "codex",
        calls: 20,
        dayCalls: 7,
        total: 1700000,
        dayTotal: 170000,
        output: 25000,
        dayOutput: 9000,
        context: 52000,
        estimated: false,
        models: "codex-example",
      },
    ],
    unmapped: { calls: 0 },
    pending: 0,
  },
};
if (process.argv.includes("--marketplace")) {
  data.accounts = demoAccounts().map((a, i) => ({
    ...a,
    email: null,
    label: i === 0 ? "Personal account" : "Work account",
  }));
  data.scan = { failed: 0, pending: false };
}
await mkdir(output, { recursive: true });
const slot = renderSlot(
  app.navPanels[0],
  { subPath: "" },
  {
    rpc: {
      dashboard: () => data,
      details: () => data,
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
    ["threads", "Треды"],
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
  const progress = renderSlot(
    app.threadHeaderRows[0],
    { threadId: "thr_example", projectId: "p", environment: null },
    {
      rpc: {
        threadProgress: () => ({
          language: "ru",
          enabled: true,
          enforce: true,
          continuation: null,
          compactSupported: true,
          limits: [
            {
              id: "context",
              label: "Контекст",
              value: 100269,
              limit: 100000,
              warning: 80000,
              percent: 100.269,
              scope: "thread",
            },
            {
              id: "quota:Fable",
              label: "Fable",
              value: 53,
              limit: 95,
              warning: 80,
              percent: (53 / 95) * 100,
              scope: "account",
            },
          ],
        }),
      },
    },
  );
  try {
    await progress.findAllByText(/100,3%/);
    const part = dom.window.document.querySelector(
      ".tl-thread-progress",
    )!.outerHTML;
    await writeFile(
      join(output, "thread.html"),
      `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Token Limiter — прогресс в треде</title><style>html{color-scheme:dark}body{margin:0;font:14px/1.5 system-ui;background:#111315;color:#edf0f4;--border:#30353e;--muted:#353535;--muted-foreground:#9ca4b0;--foreground:#edf0f4}button{font:inherit;border:1px solid #45414e;background:#24212e;color:inherit;border-radius:6px;padding:5px 9px;cursor:pointer}h2{padding:14px 20px;margin:0;font-size:18px}</style><h2>Работа над проектом · пример треда</h2>${part}<p style="padding:25px;color:#9ca4b0">Демонстрационные данные. Прогресс рассчитан от порога плагина 100 000 токенов. Исходный тред сохраняется; продолжение открывается с короткой передачей.</p></html>`,
    );
    pages.push("thread.html");
  } finally {
    progress.lifecycle.unmount();
  }
  const footer = renderSlot(
    app.experimentalSidebarFooterItems[0],
    { dismiss: () => {} } as any,
    { rpc: { footer: () => data, refresh: () => ({ ok: true }) } },
  );
  try {
    await footer.findByRole("heading", { name: "Claude Code" });
    const part = footer.container.innerHTML;
    await writeFile(
      join(output, "footer.html"),
      `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:dark}body{margin:0;padding:12px;background:#191c20;--background:#111315;--card:#191c20;--foreground:#edf0f4;--muted-foreground:#9ca4b0;--border:#30353e}body>div{max-width:440px;margin:auto}</style>${part}</html>`,
    );
    pages.push("footer.html");
  } finally {
    footer.lifecycle.unmount();
  }
  console.log(JSON.stringify({ output, pages }));
} finally {
  slot.lifecycle.unmount();
  dom.window.close();
}
