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
function run(input, policy, now = Date.now()) {
  if (!policy.enabled || !policy.enforce || now - policy.updatedAt > 30000)
    return null;
  const ru = policy.language === "ru";
  const reasons = [...(policy.stopReasons || [])];
  let context = null;
  try {
    const file = fs.realpathSync(input.transcript_path);
    const root = fs.realpathSync(policy.transcriptRoot);
    if (file.startsWith(root + path.sep)) {
      const fd = fs.openSync(file, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const buf = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
        fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
        context = contextFromTail(buf.toString("utf8"));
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
    ? { decision: "block", reason }
    : { continue: false, stopReason: reason };
}
module.exports = { run, contextFromTail };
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
    if (result) process.stdout.write(JSON.stringify(result));
  } catch {}
}
