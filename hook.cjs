// Token Limiter command hook: never sends prompts or credentials anywhere.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
function contextFromTail(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let r;
    try {
      r = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (r.type === "system" && r.subtype === "compact_boundary") return null;
    if (r.type !== "assistant" || r.message?.model === "<synthetic>") continue;
    const u = r.message?.usage;
    if (!u) continue;
    return [
      "input_tokens",
      "cache_creation_input_tokens",
      "cache_read_input_tokens",
      "output_tokens",
    ].reduce(
      (s, k) => s + (typeof u[k] === "number" ? Math.max(0, u[k]) : 0),
      0,
    );
  }
  return null;
}
function modelFromTail(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let r;
    try {
      r = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const m = r.type === "assistant" && r.message?.model;
    if (typeof m === "string" && m !== "<synthetic>") return m;
  }
  return null;
}
const families = ["fable", "opus", "sonnet", "haiku"];
function family(v) {
  if (typeof v !== "string" || !v) return null;
  const s = v.toLowerCase();
  return families.find((f) => s.includes(f)) || s.trim() || null;
}
/** Same rule as domain.windowApplies: unknown thread model stays conservative. */
function applies(windowModel, threadModel) {
  if (!windowModel) return true;
  const t = family(threadModel);
  if (!t) return true;
  const w = family(windowModel);
  return w === t || t.includes(w) || w.includes(t);
}
function run(input, policy, now = Date.now()) {
  if (!policy.enabled || !policy.enforce || now - policy.updatedAt > 30000)
    return null;
  const ru = policy.language === "ru";
  const reasons = [...(policy.stopReasons || [])];
  let context = null,
    model = null;
  try {
    const file = fs.realpathSync(input.transcript_path);
    const root = fs.realpathSync(policy.transcriptRoot);
    if (file.startsWith(root + path.sep)) {
      const fd = fs.openSync(file, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const buf = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
        fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
        const tail = buf.toString("utf8");
        context = contextFromTail(tail);
        model = modelFromTail(tail);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {}
  if (
    !(
      input.hook_event_name === "UserPromptSubmit" &&
      /^\/compact(?:\s|$)/.test(input.prompt || "")
    ) &&
    context !== null &&
    policy.contextStop > 0 &&
    context >= policy.contextStop
  )
    reasons.push(
      `${ru ? "Контекст" : "Context"} ${context.toLocaleString(policy.language)} ≥ ${policy.contextStop.toLocaleString(policy.language)}`,
    );
  const ignored = (policy.ignoredSessions || {})[input.session_id] || [];
  for (const q of policy.quotaStops || [])
    if (
      q &&
      typeof q.reason === "string" &&
      !ignored.includes(q.key) &&
      applies(q.model, model)
    )
      reasons.push(q.reason);
  const calls = policy.sessionCalls?.[input.session_id] || 0;
  if (policy.sessionCallsStop > 0 && calls >= policy.sessionCallsStop)
    reasons.push(
      `${ru ? "Лимит обращений сессии" : "Session call limit"}: ${calls}`,
    );
  if (!reasons.length) return null;
  const reason =
    "Token Limiter: " +
    reasons.join("; ") +
    (ru
      ? ". Откройте Token Limiter: сожмите контекст, начните новый тред или измените пороги."
      : ". Open Token Limiter: compact context, start a new thread, or adjust thresholds.");
  return input.hook_event_name === "UserPromptSubmit"
    ? {
        decision: "block",
        reason,
        __contextLimit:
          context !== null &&
          policy.contextStop > 0 &&
          context >= policy.contextStop,
      }
    : {
        continue: false,
        stopReason: reason,
        __contextLimit:
          context !== null &&
          policy.contextStop > 0 &&
          context >= policy.contextStop,
      };
}
module.exports = { run, contextFromTail, modelFromTail };
if (require.main === module) {
  try {
    let text = fs.readFileSync(0, "utf8");
    if (text.length > 8 * 1024 * 1024) process.exit(0);
    const input = JSON.parse(text);
    const policy = JSON.parse(
      fs.readFileSync(
        path.join(os.homedir(), ".local/share/bb-token-limiter/policy.json"),
        "utf8",
      ),
    );
    const result = run(input, policy);
    if (result) {
      const { __contextLimit, ...reply } = result;
      if (
        __contextLimit &&
        (policy.autoContinue || policy.autoCompact) &&
        typeof input.session_id === "string" &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(input.session_id)
      ) {
        const dir = path.join(
          os.homedir(),
          ".local/share/bb-token-limiter/continuation-requests",
        );
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const destination = path.join(dir, input.session_id + ".json");
        const tmp = destination + ".tmp-" + process.pid;
        fs.writeFileSync(
          tmp,
          JSON.stringify({ session: input.session_id, createdAt: Date.now() }),
          { mode: 0o600 },
        );
        fs.renameSync(tmp, destination);
      }
      process.stdout.write(JSON.stringify(reply));
    }
  } catch {}
}
