# Token Limiter for BB

[English](README.md) · [Русский](README.ru.md)

**Claude Code and Codex usage, thread statistics and configurable limits for [BB](https://getbb.app).** By **Iurii Kononov** · MIT.

Connect a provider in BB and open Token Limiter. Accounts appear automatically: you do not need to create an “accounting key”, enter credentials again or find a configuration directory.

## Features

- Real provider subscription windows, percentages and reset times. Unknown or stale usage is never presented as zero.
- Claude and Codex account widgets plus a persistent compact footer: highest fresh subscription percentage, additional accounts and refresh. Clicking the gauge opens the account cards.
- English / Russian interface, field help, responsive settings and recommended defaults.
- Seven-day token charts, per-thread and per-session statistics, provider filters, event journal and BB notifications.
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
4. Use the footer gauge or provider buttons to open account cards without leaving a thread. The gauge displays the highest current window across accounts, not a sum. `+N` counts the remaining accounts; `—` means no fresh reading. If BB has moved the control into its overflow menu, open **More footer actions → Customize** and pin **Token Limiter usage**.

The compact readout decorates only Token Limiter’s own managed footer control through a cleanup-safe content script. Disabling the plugin removes the decoration. If a future BB shell changes that control’s markup, the native disclosure remains usable as an icon. A small footer-only RPC avoids fetching thread history for the readout.

Your existing BB provider sessions and directories are used automatically. A custom path can be set under **Advanced**. Nothing in Advanced is required for a normal installation.

## Defaults and help

| Field                              |       Warning |           Stop |
| ---------------------------------- | ------------: | -------------: |
| Conversation context               | 80,000 tokens | 100,000 tokens |
| Subscription window                |           80% |            95% |
| Rolling 24-hour local token budget |           Off |            Off |
| Calls per session                  |             — |            Off |

The interface labels these recommended defaults beside each control. They are conservative plugin defaults, **not the model's context limit**. Adapt them to your models and workload.

`0` disables an individual threshold. Warning must be below stop when both are enabled. Settings apply without a restart. Monitoring and Claude enforcement start enabled. Existing over-limit Claude threads can therefore be stopped after installation. Disable **Stop at thresholds** to observe and warn only.

Codex statistics and account discovery are automatic; **Apply stops to Codex** starts **off**, including for upgrades. Review context thresholds before enabling it. Stopping a Codex Goal pauses that Goal.

The daily budget is a **rolling** 24-hour sum of input, cache and output tokens, checked separately per provider on this BB instance. It is not money or subscription allowance. A metered call is not a tool invocation; Codex calls represent unique reported usage increments, which may not equal HTTP requests.

The in-app **Help** explains every threshold, measurement, directory override, account/instance distinction and stopping limitation.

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

## Storage and removal

The BB-managed SQLite database stores counters, cursors, session/thread IDs and titles, model IDs, project paths and timestamps. It does not store prompt bodies, tool output or credentials. No plugin analytics are sent.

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
