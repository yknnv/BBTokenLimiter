import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { demoAccounts } from "../widgets";
import { defaults } from "../domain";
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
});
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  Node: { value: dom.window.Node, configurable: true },
});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

test("dashboard renders real quota and edits validated user thresholds through RPC", async () => {
  const { loadPluginApp, renderSlot } =
    await import("@get-bb/plugin-sdk/testing/app");
  const { fireEvent, act } = await import("@testing-library/react");
  const app = await loadPluginApp(() => import("../app"));
  let saved: any = null;
  const data = {
    policy: { ...defaults, language: "ru" },
    policyError: null,
    instanceId: "fixture",
    quota: {
      checkedAt: Date.now(),
      status: "ok",
      windows: [{ name: "5 часов", percent: 42, resetsAt: null }],
    },
    scan: { pending: false, failed: 0, lastScan: Date.now() },
    hookStatus: "установлен",
    daily: { calls: 20, input: 100, write: 200, read: 300, output: 400 },
    threadStats: {
      pending: 0,
      error: null,
      catalogComplete: true,
      unmapped: { calls: 1, total: 20 },
      rows: [
        {
          id: "thr_usage",
          title: "Thread usage fixture",
          status: "idle",
          archived: 0,
          context: 42000,
          estimated: 1,
          calls: 9,
          dayCalls: 4,
          total: 900,
          dayTotal: 400,
          output: 90,
          dayOutput: 40,
          input: 10,
          write: 20,
          read: 780,
          nativeCalls: 2,
          lastAt: Date.now(),
          models: "claude-test",
        },
      ],
    },
    active: [],
    shared: [],
    journal: [],
    sessions: [],
  };
  const slot = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    {
      rpc: {
        dashboard: () => data,
        details: () => data,
        configure: (p: any) => {
          saved = p;
          return p;
        },
        refresh: () => ({ ok: true }),
      },
    },
  );
  try {
    await slot.findByText("42%");
    fireEvent.click(
      await slot.findByRole("button", { name: "Предпросмотр", exact: true }),
    );
    await slot.findAllByText("100%");
    assert.ok(
      slot
        .getByRole("button", { name: /Использовать сброс/ })
        .hasAttribute("disabled"),
    );
    assert.ok(slot.getByText(/демонстрационные данные/));
    fireEvent.click(slot.getByRole("button", { name: "Треды", exact: true }));
    await slot.findAllByText("Thread usage fixture");
    fireEvent.click(slot.getByRole("button", { name: "Токены", exact: true }));
    assert.equal(
      slot
        .getByRole("columnheader", { name: /Токены/ })
        .getAttribute("aria-sort"),
      "ascending",
    );
    fireEvent.click(slot.getByRole("button", { name: "Токены", exact: true }));
    assert.equal(
      slot
        .getByRole("columnheader", { name: /Токены/ })
        .getAttribute("aria-sort"),
      "descending",
    );

    assert.equal(
      (slot.getByLabelText("Период статистики") as HTMLSelectElement).value,
      "day",
    );
    fireEvent.change(slot.getByLabelText("Период статистики"), {
      target: { value: "all" },
    });
    await slot.findByText("900");
    fireEvent.click(
      slot.getByRole("button", { name: "Настройки", exact: true }),
    );
    const control = slot.getByLabelText(
      "Контекст: остановка, токены",
    ) as HTMLInputElement;
    fireEvent.change(control, { target: { value: "120000" } });
    fireEvent.click(slot.getByRole("button", { name: "Сохранить настройки" }));
    await slot.findByText("Настройки сохранены и применены");
    assert.equal(saved.contextStop, 120000);
    fireEvent.change(slot.getByLabelText("Language / Язык"), {
      target: { value: "en" },
    });
    await slot.findByText("Save settings");
    assert.ok(slot.getByText("Subscription usage · whole account"));
    fireEvent.click(slot.getByRole("button", { name: "Help", exact: true }));
    await slot.findByText("How do I get started?");
    assert.ok(slot.getByText(/What were/));
    assert.equal(app.experimentalSidebarFooterItems.length, 1);
    fireEvent.click(
      slot.getByRole("button", { name: "Overview", exact: true }),
    );
    fireEvent.change(slot.getByLabelText("Filter by thread"), {
      target: { value: "thr_usage" },
    });
    fireEvent.click(
      slot.getByRole("button", { name: "Sessions", exact: true }),
    );
    assert.equal(
      (slot.getByLabelText("Filter by thread") as HTMLSelectElement).value,
      "thr_usage",
    );
    let closed = 0,
      refreshed = 0;
    const footer = renderSlot(
      app.experimentalSidebarFooterItems[0],
      { dismiss: () => closed++ } as any,
      {
        rpc: {
          footer: () => ({
            policy: { language: "en" },
            accounts: [
              {
                id: "go",
                provider: "acp-opencode",
                label: "OpenCode",
                email: null,
                plan: null,
                status: "unauthenticated",
                observedAt: null,
                windows: [],
              },
              ...demoAccounts(),
            ],
          }),
          refresh: () => {
            refreshed++;
            return { ok: true };
          },
        },
      },
    );
    try {
      await footer.findByRole("button", { name: "Close usage window" });
      await footer.findByRole("heading", { name: "OpenCode" });
      assert.equal(
        footer.getAllByRole("button", { name: "Refresh usage" }).length,
        1,
      );
      assert.equal(footer.getAllByRole("button", { name: /Close/ }).length, 1);
      assert.deepEqual(
        Array.from(footer.container.querySelectorAll(".tl-account")).map(
          (el: any) => el.dataset.provider,
        ),
        ["claude-code", "codex", "acp-opencode"],
      );
      await act(async () => {
        fireEvent.click(footer.getByRole("button", { name: "Refresh usage" }));
        await new Promise((r) => setTimeout(r, 0));
      });
      assert.equal(refreshed, 1);
      fireEvent.click(
        footer.getByRole("button", { name: "Close usage window" }),
      );
      assert.equal(closed, 1);
    } finally {
      footer.lifecycle.unmount();
    }
    const progress = renderSlot(
      app.threadHeaderRows[0],
      { threadId: "thr_usage", projectId: "p", environment: null },
      {
        rpc: {
          threadProgress: () => ({
            language: "en",
            enabled: true,
            enforce: true,
            compactSupported: true,
            limits: [
              {
                id: "context",
                label: "Context",
                value: 100269,
                limit: 100000,
                warning: 80000,
                percent: 100.269,
                scope: "thread",
              },
            ],
            continuation: null,
          }),
          continueThread: () => ({ threadId: "thr_new" }),
          compact: () => ({ ok: true }),
        },
      },
    );
    try {
      await progress.findByText(/Context: 100.3%/);
      assert.ok(progress.getByRole("button", { name: "Compact context" }));
      await act(async () => {
        fireEvent.click(
          progress.getByRole("button", { name: "Continue in a new thread" }),
        );
        await new Promise((r) => setTimeout(r, 0));
      });
      assert.ok(progress.inspection.navigateCalls.length > 0);
    } finally {
      progress.lifecycle.unmount();
    }
  } finally {
    slot.lifecycle.unmount();
    dom.window.close();
  }
});
