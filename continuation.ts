import type {
  BbPluginApi,
  MessageDispatchHookContext,
} from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";
type Threads = BbPluginApi["sdk"]["threads"];
/** Extracts task text only from documented client request envelopes, never tool/assistant bodies. */
export function requestText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value.map(requestText).filter(Boolean).join("\n");
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (v.type === "text" && typeof v.text === "string") return v.text;
    if ("input" in v) return requestText(v.input);
    if ("params" in v) return requestText(v.params);
    if ("request" in v) return requestText(v.request);
  }
  return "";
}
export class Continuations {
  constructor(
    private db: Database.Database,
    private threads: Pick<
      Threads,
      | "get"
      | "spawn"
      | "events"
      | "defaultExecutionOptions"
      | "experimental_headState"
      | "list"
      | "experimental_listPluginMetadata"
    >,
  ) {}
  status(source: string) {
    return this.db
      .prepare(
        "SELECT source,target,root,created_at createdAt,error FROM continuations WHERE source=?",
      )
      .get(source) as
      | {
          source: string;
          target: string | null;
          root: string;
          createdAt: number;
          error: string | null;
        }
      | undefined;
  }
  async create(
    source: string,
    blocks?: MessageDispatchHookContext["input"]["blocks"],
    execution?: MessageDispatchHookContext["requestedExecution"],
  ): Promise<string> {
    const prior = this.status(source);
    if (prior?.target) return prior.target;
    if (prior) {
      // Recover an acknowledged create after a process crash; never blindly create twice.
      try {
        const rows = await this.threads.list({
          includeHidden: true,
          limit: 100,
        });
        const metas = await this.threads.experimental_listPluginMetadata({
          pluginId: "token-limiter",
          threadIds: rows.map((r) => r.id),
        });
        const found = metas.threads.find(
          (m) => m.metadata?.continuedFrom === source,
        );
        if (found) {
          this.db
            .prepare(
              "UPDATE continuations SET target=?,error=NULL WHERE source=?",
            )
            .run(found.threadId, source);
          return found.threadId;
        }
      } catch {}
      throw new Error(
        "Continuation creation is pending or failed. Check the thread list before retrying; a duplicate was prevented.",
      );
    }
    const t = await this.threads.get({ threadId: source });
    let goalObjective = "";
    if (t.providerId === "codex") {
      const events = await this.threads.events.list({
        threadId: source,
        types: ["thread/goal/updated", "thread/goal/cleared"],
        order: "desc",
        limit: "1",
      });
      const event = events[0];
      if (event?.type === "thread/goal/updated") {
        const goal = event.data;
        if (
          goal.status !== "complete" &&
          (goal.tokenBudget !== null ||
            goal.status === "budgetLimited" ||
            goal.status === "usageLimited")
        )
          throw new Error(
            "A budgeted or usage-limited Codex Goal cannot be moved automatically. Compact or resume the original Goal to preserve its budget.",
          );
        goalObjective = goal.objective;
      }
    }
    const prev = this.db
      .prepare("SELECT root FROM continuations WHERE target=?")
      .get(source) as { root: string } | undefined;
    const root = prev?.root || source;
    const count = this.db
      .prepare(
        "SELECT count(*) n FROM continuations WHERE root=? AND created_at>?",
      )
      .get(root, Date.now() - 86400000) as { n: number };
    if (count.n >= 3)
      throw new Error(
        "Automatic continuation chain limit reached (3 per 24 h). Start a new task manually.",
      );
    const texts: string[] = goalObjective ? [goalObjective] : [];
    try {
      const events = await this.threads.events.list({
        threadId: source,
        types: ["client/turn/requested", "client/turn/start"],
        order: "desc",
        limit: "60",
      });
      for (const event of events) {
        const d = event.data as any;
        if (d.initiator !== "user" && d.initiator !== "agent") continue;
        const text = requestText(d.input || d.request);
        if (text.trim() && text.length > 15 && !texts.includes(text)) {
          texts.push(text);
          if (texts.length === 3) break;
        }
      }
    } catch {}
    const current = blocks ? requestText(blocks) : "";
    if (current && !texts.includes(current)) texts.unshift(current);
    if (!texts.length)
      throw new Error(
        "No current task could be recovered. Start a new thread and describe what to continue.",
      );
    let todos = "";
    try {
      const head = await this.threads.experimental_headState({
        threadId: source,
      });
      if (head.pendingTodos)
        todos = JSON.stringify(head.pendingTodos).slice(0, 2400);
    } catch {}
    const handoff = `Continue the task from @thread:${source} (${t.title || source}). The source reached its configured context threshold; this is a fresh conversation, not a fork. Work in the existing workspace. Full chat history has not been copied.\n\nRecent task instructions (newest first):\n${texts.join("\n\n").slice(0, 12000)}${todos ? "\n\nLast recorded todo state:\n" + todos : ""}\n\nCheck the workspace state before continuing. The source thread is a reference if specific earlier details are needed.`;
    const opts =
      execution ||
      (await this.threads.defaultExecutionOptions({ threadId: source }));
    const claimed = this.db
      .prepare(
        "INSERT OR IGNORE INTO continuations(source,target,root,created_at,error) VALUES(?,NULL,?,?,NULL)",
      )
      .run(source, root, Date.now());
    if (!claimed.changes) return this.create(source, blocks, execution);
    try {
      const next = await this.threads.spawn({
        projectId: t.projectId,
        environment: t.environmentId
          ? { type: "reuse", environmentId: t.environmentId }
          : { type: "project-default" },
        providerId: execution?.providerId || t.providerId,
        ...(opts?.model ? { model: opts.model } : {}),
        ...(opts?.permissionMode
          ? { permissionMode: opts.permissionMode }
          : {}),
        ...(opts?.reasoningLevel
          ? { reasoningLevel: opts.reasoningLevel }
          : {}),
        ...(opts?.serviceTier ? { serviceTier: opts.serviceTier } : {}),
        ...(t.parentThreadId
          ? {
              parentThreadId: t.parentThreadId,
              parentNotifications: t.parentNotifications,
            }
          : {}),
        sectionId: t.sectionId,
        title: (t.title || "Task").slice(0, 150) + " · continuation",
        visibility: "visible",
        pluginMetadata: { continuedFrom: source, continuationRoot: root },
        input: [
          { type: "text", text: handoff, mentions: [] },
          ...(blocks || []),
        ],
      });
      this.db
        .prepare("UPDATE continuations SET target=?,error=NULL WHERE source=?")
        .run(next.id, source);
      return next.id;
    } catch (e) {
      this.db
        .prepare("UPDATE continuations SET error=? WHERE source=?")
        .run(
          "Create failed; check for a pending continuation before retrying.",
          source,
        );
      throw e;
    }
  }
}

export function continuationFailure(error: unknown, language: string) {
  const message = error instanceof Error ? error.message : String(error);
  if (language !== "ru") return message;
  if (message.includes("chain limit"))
    return "Достигнут предел автопродолжений: 3 на цепочку за 24 часа. Создайте новую задачу вручную.";
  if (message.includes("pending or failed"))
    return "Создание продолжения не подтверждено. Проверьте список тредов; повторное создание остановлено, чтобы не получить дубликат.";
  if (message.includes("No current task"))
    return "Не удалось восстановить текущую задачу. Создайте новый тред и укажите, что продолжить.";
  if (message.includes("Codex Goal"))
    return "У цели Codex есть отдельный бюджет или лимит. Автоперенос отключён, чтобы сохранить его: сожмите контекст или возобновите исходную цель вручную.";
  return message;
}
