import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  compactUsage,
  mountFooterIndicator,
  publishFooter,
  footerLabel,
} from "../footer-indicator";
import { demoAccounts } from "../widgets";
test("compact footer uses the highest fresh window, not a sum, and keeps unknown data unknown", () => {
  const a = demoAccounts();
  const base = {
    accounts: a,
    language: "en" as const,
    busy: false,
    error: false,
  };
  assert.equal(compactUsage(base).percent, "100%");
  assert.equal(compactUsage(base).additional, 1);
  const now = Date.now();
  a[1].observedAt = now - 3600000;
  assert.equal(compactUsage(base, now).percent, "57%");
  a[0].windows[0].resetsAt = new Date(now - 1000).toISOString();
  assert.equal(compactUsage(base, now).percent, "53%");
  assert.equal(compactUsage({ ...base, error: true }, now).percent, "—");
  assert.equal(compactUsage({ ...base, accounts: [] }, now).percent, "—");
});
test("owned footer decoration updates, preserves native disclosure and cleans up after host remount/abort", async () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="row"><button aria-label="Other plugin">Other</button></div></body></html>',
  );
  const doc = dom.window.document;
  Object.defineProperty(globalThis, "MutationObserver", {
    value: dom.window.MutationObserver,
    configurable: true,
  });
  const row = doc.getElementById("row")!;
  const create = () => {
    const b = doc.createElement("button");
    b.setAttribute("aria-label", footerLabel);
    b.setAttribute("title", "original");
    b.style.width = "26px";
    b.innerHTML = "<svg></svg>";
    const wrapper = doc.createElement("span");
    wrapper.dataset.footerItem = "plugin:token-limiter/usage";
    wrapper.style.display = "block";
    wrapper.append(b);
    row.append(wrapper);
    return b;
  };
  let b = create(),
    opened = 0,
    refreshed = 0;
  b.addEventListener("click", () => opened++);
  const controller = new AbortController();
  const dispose = mountFooterIndicator(controller.signal, doc);
  publishFooter(
    { accounts: demoAccounts(), language: "ru", busy: false, error: false },
    () => refreshed++,
  );
  assert.equal(
    b.querySelector("[data-token-limiter-badge]")?.textContent,
    "100%",
  );
  assert.equal(
    b.querySelector("[data-token-limiter-additional]")?.textContent,
    "+1",
  );
  assert.equal(
    doc.querySelector('[aria-label="Other plugin"]')?.textContent,
    "Other",
  );
  b.click();
  assert.equal(opened, 1);
  (
    doc.querySelector("[data-token-limiter-refresh]") as HTMLButtonElement
  ).click();
  assert.equal(refreshed, 1);
  assert.equal(opened, 1);
  const oldWrapper = b.parentElement!;
  b.remove();
  b = create();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(b.querySelectorAll("[data-token-limiter-badge]").length, 1);
  assert.equal(doc.querySelectorAll("[data-token-limiter-refresh]").length, 1);
  controller.abort();
  dispose();
  assert.equal(b.style.width, "26px");
  assert.equal(b.parentElement!.style.display, "block");
  assert.equal(oldWrapper.style.display, "block");
  assert.equal(b.title, "original");
  assert.equal(doc.querySelector("[data-token-limiter-badge]"), null);
  assert.equal(doc.querySelector("[data-token-limiter-refresh]"), null);
  publishFooter(
    { accounts: demoAccounts(), language: "en", busy: false, error: false },
    () => {},
  );
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(doc.querySelector("[data-token-limiter-badge]"), null);
  dom.window.close();
});
