# Token Limiter for BB

[English](README.md) · [Русский](README.ru.md)

**Claude Code, Codex and OpenCode usage, thread statistics and configurable limits for [BB](https://getbb.app).** By **Iurii Kononov** · MIT.

Connect a provider in BB and open Token Limiter. Accounts appear automatically: you do not need to create an “accounting key”, enter credentials again or find a configuration directory.

## Features

- Real provider subscription windows, percentages and reset times. Unknown or stale usage is never presented as zero.
- Claude and Codex account widgets plus a persistent compact footer: highest fresh subscription percentage, additional accounts and refresh. Clicking the gauge opens the account cards.
- English / Russian interface, field help, responsive settings and recommended defaults.
- Seven-day charts and shared thread/account/provider filters across detailed statistics, sessions and events. Subscription cards retain provider-specific names such as **Fable**.
- A thread header showing progress toward your configured stop thresholds, with a link to that thread’s detail view.
- Optional automatic continuation in a fresh thread when context fills up. No full-history fork or extra summarization model call.
- Separate input, cache write, cache read and output counters. Output already includes reported thinking/reasoning; it is not added twice.
- Configurable context, subscription, rolling 24-hour token and per-session call thresholds.
- A **Preview** page with synthetic Claude/Codex widgets, including exhausted, unavailable and stale states. The disabled reset button is a design preview, not a live account capability.

The plugin is independent of the **Agent usage** display plugin. Account inventory and subscription observations come from the providers' public `provider-usage.v1` RPCs. Removing Agent usage does not remove those provider APIs.

## Install

Requires BB **0.50.1+**, Plugin SDK **0.6.157+** and Node.js on the BB host. Install where your agents run:

```sh
bb plugin install git:https://github.com/yknnv/BBTokenLimiter.git
```

1. Sign in to Claude Code and/or Codex in **BB → Providers**.
2. Open **Token Limiter → Overview**. Initial history import is incremental.
3. Open **Settings** to choose English or Russian and review the defaults.
4. Use the single footer gauge to open account cards without leaving a thread. The gauge displays the highest current window across accounts, not a sum. `+N` counts the remaining accounts; `—` means no fresh reading. If BB has moved the control into its overflow menu, open **More footer actions → Customize** and pin **Token Limiter usage**.

The compact readout decorates only Token Limiter’s own managed footer control through a cleanup-safe content script. Disabling the plugin removes the decoration. If a future BB shell changes that control’s markup, the native disclosure remains usable as an icon. A small footer-only RPC avoids fetching thread history for the readout.

Your existing BB provider sessions and directories are used automatically. A custom path can be set under **Advanced**. Nothing in Advanced is required for a normal installation.

## Defaults and help

| Field                              |       Warning |           Stop |
| ---------------------------------- | ------------: | -------------: |
| Conversation context               | 80,000 tokens | 100,000 tokens |
| Subscription window                |           80% |            95% |
| Model-specific window (e.g. Fable) |           80% |            95% |
| Rolling 24-hour local token budget |           Off |            Off |
| Calls per session                  |             — |            Off |

The interface labels these recommended defaults beside each control. They are conservative plugin defaults, **not the model's context limit**. Adapt them to your models and workload.

`0` disables an individual threshold. Warning must be below stop when both are enabled. Settings apply without a restart. Monitoring and Claude enforcement start enabled. Existing over-limit Claude threads can therefore be stopped after installation. Disable **Stop at thresholds** to observe and warn only.

Codex statistics and account discovery are automatic; **Apply stops to Codex** starts **off**, including for upgrades. Review context thresholds before enabling it. Stopping a Codex Goal pauses that Goal.

Model-specific subscription windows (for example a separate weekly **Fable** limit) have their own warning/stop thresholds and only affect threads running that model; a thread whose model is not known yet is checked against account-wide windows only, until its model is resolved. When a subscription window stops a thread, the Token Limiter bar in that thread offers **Ignore until reset**: only that thread, only the listed windows, and only until each window's reset time. Context, daily and call limits still apply, and the provider itself may refuse at 100%. **Stop ignoring** reverts it.

The daily budget is a **rolling** 24-hour sum of input, cache and output tokens, checked separately per provider on this BB instance. It is not money or subscription allowance. A metered call is not a tool invocation; Codex calls represent unique reported usage increments, which may not equal HTTP requests.

The in-app **Help** explains every threshold, measurement, directory override, account/instance distinction and stopping limitation.

## When a thread reaches its context threshold

A message such as `Context: 100,269 tokens` refers to **that thread**, not necessarily its parent. The header shows `100.3% · 100,269 / 100,000` for the default stop threshold. This percentage is relative to the plugin threshold, not the model context window.

Choose **Continue in a new thread** in the header, or choose **Continue in a new thread** under **At 100% of a thread’s context threshold** in Settings (`autoContinue`). It defaults off in public installations. The plugin confirms the source has stopped, creates a fresh sibling in the same workspace, preserves provider/model/permissions/reasoning/service tier, and carries bounded recent task instructions, available todo state and a source reference. It does not copy the full conversation or fork provider history. Attachments in the currently blocked dispatch are preserved. The original thread and files remain available.

The blocked response and header point to the continuation. If it already exists, a repeat is redirected to it rather than creating another; a **new** message sent to the old thread after transfer must be sent in the continuation. Creation is recorded durably; uncertain failures do not cause blind duplicate retries. At most three continuations are created per chain per rolling 24 hours. Missing task state produces an actionable message instead of an empty agent.

Subscription and rolling daily stops still apply: a new thread never resets those budgets. Transfer is also refused if the source session has already reached its call-count stop; a fresh session has its own call counter. Budgeted/usage-limited Codex Goals are not automatically moved into unbudgeted threads; compact or resume the original Goal to preserve its budget. `/compact` is another recovery option for Claude. Stopping a thread alone is not a solution when you need to continue the task.

## Detail filters and account coverage

Thread, account and provider filters are shared across Overview, Accounts, Threads, Sessions and Events. The footer’s **Details →** opens this view; the thread header opens it already filtered to that thread. Subscription windows remain account-wide and cannot be decomposed into thread percentages.

Logs lacking an authoritative account identity remain **Account not identified**. Selecting an account excludes those records by default. **Include this provider’s usage without verified account attribution** includes them explicitly, labelled as unassigned. Empty account-filtered results are not evidence of zero usage. Current credentials never relabel historical calls, including after switching accounts. The public provider/BB data may not contain enough identity to provide exact historical per-account allocation.

## Accounts, instances and privacy of attribution

Accounts are discovered from the provider's resource inventory. Display emails and administrator labels are never used to merge quota identities. Multiple resources remain separate. When several accounts of one provider are present and thread-to-account routing is ambiguous, account quota stops are disabled rather than applied to the wrong thread. Local context and token thresholds still work.

Historical tokens belong to local sessions and BB threads. The plugin does **not** claim that all recorded history belongs to the account currently signed in. Changing an account does not relabel old usage. Shared subscription percentages must not be added together.

Earlier versions called BB instances “accounting keys”. Names such as `yu`, `kate`, `leo` and `shared-claude` were private deployment choices, not built-in accounts or required setup. They have no role in provider authentication. Existing values remain under Advanced for administrator export compatibility; normal users see actual provider accounts.

## Collection and stopping

- Claude: scans `CLAUDE_CONFIG_DIR` or `~/.claude`, deduplicating usage by assistant message ID. Native Claude subagent usage stays with its root session.
- Codex: scans `CODEX_HOME` or `~/.codex` (`sessions` and `archived_sessions`). Cumulative increments are deduplicated; cached input is subtracted from total input. Replayed fork history before the fork start is not charged again.
- BB child threads stay separate. Retained BB identities link historical sessions to thread titles. Unmatched usage stays in a visible **unmapped** total. Native Codex sessions without a retained BB identity may remain unmapped; the plugin does not guess their parent or sum guessed parent/child usage.
- New BB dispatches are checked before sending; active threads are checked about every five seconds. Claude also has local command hooks before prompts and after tools/subagents. Codex uses BB-level checks. External CLI processes are not stopped by BB thread checks.
- Already-dispatched requests can finish. This is a threshold guard, **not a guaranteed billing cap**. A stop is confirmed only after BB reports the thread no longer running. BB explicit policy overrides can bypass dispatch hooks.
- Subscription observations older than five minutes or past their reset time are not used for stops. Failed readings, authentication errors and rate limits remain unknown. Context and local counters continue to work.
- Refresh uses the provider-owned cache; it does not issue model requests. On older installations without resource APIs, Claude's existing local OAuth usage adapter is a fallback, with persisted cache/backoff. It sends the token only to Anthropic's usage endpoint and never returns credentials to the frontend.

Manual `/compact` remains allowed for Claude recovery and itself consumes allowance. Native Claude hooks may require resuming an existing session once after installation. A missing/stale hook policy fails open after 30 seconds. The hook path assumes one BB installation per OS home; use separate OS users/container homes for isolated installations.

The current public usage API has no reset inventory or reset action. **Use a reset** is therefore disabled and explicitly demo-only in Preview. Live widgets never invent available resets.

## Optional administrator summaries

Each instance keeps its own random persistent ID and settings. Advanced **BB instance name** is only a display label, not an API key or account selector. The legacy group is retained for existing exports and does not determine account limits.

An installation writes `~/.local/share/bb-token-limiter/summary.json`. An administrator can combine trusted summaries into their own `shared.json`:

```sh
python3 scripts/aggregate.py --output /path/to/admin/shared.json \
  /path/to/first/summary.json /path/to/second/summary.json
```

`node scripts/aggregate.mjs` is equivalent. Schedule outside BB if needed. Only sanitized instance labels, counters and subscription windows are shared: no emails, sessions, paths, thread titles, prompts, credentials or chats. Other users' home directories need not be mounted into the administrator's container. These summaries are shown as **Connected BB instances**, separate from provider accounts. Thresholds are local, not centrally locked organizational policy.

## Context scope, compaction and subscription capacity

- **Context: per thread.** Warning and stop token values are checked separately for each conversation. The thread meter is relative to your configured stop threshold, not the model’s maximum context window.
- **Subscription: entire provider account.** Includes other threads and devices. Five-hour, weekly and model-specific windows are checked independently against the configured percentages, never added together. Usage APIs report percentages/reset times, not a guaranteed token allowance for each window; the UI says when token capacity is unpublished. See [Claude usage vs length](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work) and [Codex plan usage](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan).
- **Local 24-hour budget: all threads of a provider on this BB instance.** Independent of subscription quota. Session call thresholds apply to an individual provider session.

Choose one action at **100% of the context stop threshold**: stop, compact this thread, or continue in a fresh thread. Default: stop. Existing settings are preserved. Manual **Compact context** is available in the thread header. Compaction uses BB’s native provider operation, consumes usage and does not refund subscription quota. It stops the active run before summarizing. Pending input remains queued in BB; the plugin avoids sending a duplicate continuation when input is queued. Failed automatic compaction requires manual retry, preventing paid retry loops. Paused Codex Goals stay paused; an interrupted active Goal resumes through `/goal resume`, preserving its budget. Other subscription and local caps still apply. Auto-compaction and fresh-thread continuation are mutually exclusive.

### OpenCode

OpenCode usage is collected automatically from its local SQLite database using read-only, bounded metadata queries. Defaults: `OPENCODE_DB`, otherwise `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`. An optional absolute-path override is in Advanced settings. Supported layouts: v2 `session_message` / `session_v2` and legacy SQLite `message` / `session`. Requires runtime SQLite support (Node 22+ `node:sqlite` or Bun); unsupported layouts/runtimes show partial coverage instead of zero usage. [OpenCode data paths](https://opencode.ai/docs/troubleshooting/).

Model/provider names, token counters and session metadata are imported; prompts, message parts, credential tables and blobs are not selected. V2 output includes separate reasoning once. Native child sessions roll up to their root; BB-mapped child sessions stay separate. Routed model IDs remain visible in statistics. OpenCode Go subscription windows are shown only when supplied by BB’s provider usage API; other routed providers’ quotas are not guessed. **Apply stops to OpenCode** defaults to off, with statistics enabled. Legacy installations that only store JSON files need migration to SQLite before this collector can read them.

## Storage and removal

The BB-managed SQLite database stores counters, cursors, session/thread IDs and titles, model IDs, project paths and timestamps. It does not store prompt bodies, tool output or credentials. No plugin analytics are sent.

The ledger is normally `<BB data directory>/plugins/token-limiter/data.db` (plus SQLite WAL/SHM). Settings use BB-managed plugin storage; runtime paths are listed in Help. Each isolated BB has its own ledger. Use a SQLite online backup or stop BB before copying the database and its WAL; do not copy only a live main file. No automatic retention purge is currently configured.

Runtime policy, hook and export files live under `~/.local/share/bb-token-limiter/` with restrictive permissions where supported. The plugin preserves unrelated Claude settings/hooks and saves a first backup before merging its hook entries. It does not edit project prompts or instructions.

Disabling/unloading disables the local policy. For full cleanup, remove only Claude hook entries containing `/bb-token-limiter/hook.cjs` (or the Windows equivalent); do not overwrite newer unrelated settings with an old backup. Removing original logs does not delete already collected counters.

Scans are incremental and bounded, do not follow symlinks, and visibly flag unreadable or oversized records. Records over four MiB can be skipped, so coverage may be partial. Empty installations are valid and show an onboarding state. BB's configured push-notifications plugin delivers alerts; no Telegram/webhook credentials are bundled.

## CLI and development

```sh
bb token-limiter status --json
bb token-limiter refresh --json
bb plugin config token-limiter set language ru
bb plugin config token-limiter set contextStop 100000
bb plugin config token-limiter set enforce false
```

```sh
npm ci --include=dev
npm test
npm run typecheck
bb plugin build
bb plugin install path:/absolute/path/to/BBTokenLimiter
```

Fixture previews: `npx tsx scripts/render-preview.ts /absolute/output/directory`. Generated previews contain synthetic accounts, no private deployment data. They are static captures of real UI components, not connected dashboards.

This is an independent community plugin, not an Anthropic, OpenAI or BB product. See [LICENSE](LICENSE).

## Dashboard controls

Provider cards are ordered Claude Code, Codex, then OpenCode. The sidebar usage window has one shared refresh and close control. Click any Threads column header to toggle sorting; numeric totals follow the selected period and unknown context stays last. The overview includes a real token composition bar and provider-colored charts. Partial-import details are collapsed at the bottom of the page.
