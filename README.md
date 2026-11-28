# BBTokenLimiter

A self-hosted **Claude Code usage meter and threshold guard for [bb](https://getbb.app)**.

- Counts input, cache writes, cache reads and output separately, including native subagents.
- Deduplicates repeated assistant content blocks and cloned transcript history by API message ID.
- Displays the account's real five-hour and weekly subscription percentages, when Claude's authenticated usage endpoint is available. Percentages are **not inferred from tokens**.
- User-configurable warning and stop thresholds for context, subscription utilization, rolling 24-hour tokens and model calls per session.
- Named accounting keys per bb installation/container, plus optional administrator-only aggregation across installations.
- Dashboard, **per-thread statistics by bb title/ID**, per-session breakdown, event journal, bb notifications, settings and CLI.
- Thread statistics switch between rolling 24 hours and all recorded history, include native subagents, show the last stored context reading and keep separate bb child threads separate. Unknown session-to-thread links remain explicitly unmapped; totals are never guessed from folder names.

**Initial provider support: Claude Code only.** Codex, OpenCode and other providers are not metered or stopped by this version.

## Installation

Requires bb **0.50.1** or later with Plugin SDK **0.6.157** or later and Node.js on the bb server. Install in the bb instance where Claude Code runs:

```sh
bb plugin install git:https://github.com/yknnv/BBTokenLimiter.git
```

For a local checkout:

```sh
npm ci --include=dev
npm run typecheck
npm test
bb plugin build
bb plugin install path:/absolute/path/to/BBTokenLimiter
```

Open **Token Limiter** in bb's sidebar, then **Settings**. The plugin settings are also available under Settings → Installed plugins → Token Limiter.

## Defaults

| Setting | Warning | Stop |
|---|---:|---:|
| Context tokens | 80,000 | 100,000 |
| Subscription utilization, per reported window | 80% | 95% |
| Rolling 24-hour tokens | Disabled | Disabled |
| Model calls per Claude session | — | Disabled |

`0` disables an individual threshold. Warning must be below stop when both are enabled. Changes apply without restarting bb. **Enforcement is on by default**: an existing over-limit Claude session may be stopped after installation. Turn enforcement off for observation-only use. Notifications remain on when observing.

Tokens in the rolling budget are the sum of input, cache writes, cache reads and output. Cache tokens have different economics from output. This budget is a local accounting convention, not a subscription allowance or a monetary budget.

## How stopping works

1. A bb dispatch hook refuses subsequent Claude messages when the last reported context/account/session counters exceed a stop threshold.
2. A background meter reconciles running Claude threads every five seconds and requests `threads.stop`. A stop is recorded as confirmed only after bb acknowledges it.
3. Command hooks in Claude's user settings check before a user prompt and after tool use, including native subagent sessions. They read a local policy snapshot and the most recent transcript usage, without a model call.

**This is a threshold guard, not an exact per-request firewall or a guaranteed spending cap.** Already-dispatched requests can finish. Usage is observed after the provider reports it; a large prompt, result or parallel worker can overshoot. bb's explicit policy overrides can bypass dispatch hooks. Child processes/independent bb servers are not all recursively killed by stopping one thread. Native hooks are loaded by Claude Code, so an existing session may need to be stopped and resumed once after installation to load them.

A stale/missing native-hook policy fails open after 30 seconds. Missing context is unknown, not zero. Subscription readings older than five minutes, expired windows, 401/429 failures and unavailable data do not trigger subscription stops. Context and local token thresholds continue to work. A failed measurement is shown as unavailable.

Manual compaction is allowed as a recovery operation. Compaction itself uses Claude and can consume allowance. It is not a way to bypass the account's own provider limit.

## Subscription access

Set **Claude config directory** for a custom path; otherwise `CLAUDE_CONFIG_DIR` or `~/.claude` is used. The plugin reads the existing Claude configuration directory’s `.credentials.json` OAuth access token **locally**, and sends it only to `https://api.anthropic.com/api/oauth/usage`. It does not refresh or export the token, save its value or print it in errors. This provider endpoint is best-effort and can change. Successful readings are persisted across reloads; normal polls are at least two minutes apart with per-instance jitter. Errors use exponential backoff, starting at five minutes for HTTP 429. A failed poll keeps the last successful percentage and its original timestamp, visibly marked; stale values are not used for stops. The adapter reads the Claude credential file and, for the standard macOS configuration, falls back to the `Claude Code-credentials` Keychain item through the system `security` utility. A locked or denied Keychain, nonstandard credential-store-only logins and unsupported storage layouts can report subscription usage as unavailable. Token metering still works where transcripts are present.

API keys do not provide a Claude subscription percentage. If several containers use the same subscription, they see the same account percentage: **do not add those percentages together**. Consumption from claude.ai or other machines can affect the reported percentage but will not appear in local transcript totals.

## Accounting keys and multiple containers

Each installation has a persistent random `instanceId`. Set a human-readable `keyLabel` such as `work`, `personal` or `team-a`, and an `accountGroup` identifying the subscription it uses. These are **accounting labels**, not API credentials. Renaming a label does not erase historical usage. One installation meters its Claude transcript tree; it cannot identify which of multiple API credentials was used inside the same transcript tree.

Histories and credentials stay isolated. Each installation writes only a small counter summary to:

```
~/.local/share/bb-token-limiter/summary.json
```

For an administrator's combined Keys page, use `scripts/aggregate.mjs` with trusted local paths to summaries and write the result to that administrator installation's `~/.local/share/bb-token-limiter/shared.json`:

```sh
node scripts/aggregate.mjs \
  --output /path/to/admin/shared.json \
  /path/to/first/summary.json /path/to/second/summary.json
```

A Python 3 equivalent is available as `python3 scripts/aggregate.py --output /path/to/admin/shared.json /path/to/first/summary.json /path/to/second/summary.json`. The Python helper keeps the previous aggregate if any source is invalid. Schedule either command externally if desired. The script exports only sanitized counters, reported subscription percentages/reset times, key labels and subscription-group labels. It never exports sessions, paths, chats, OAuth tokens or API keys. Do not mount other users' home directories into a bb container just to aggregate counters. Other users can independently edit their own installation's thresholds; this plugin does not provide centrally locked organization policies.

## Storage, privacy and removal

- Token counters and scan cursors: bb-managed plugin SQLite database.
- Runtime policy, the local command hook and exported summary: `~/.local/share/bb-token-limiter/`, mode 0700/0600 where supported.
- The plugin merges only its own entries into `~/.claude/settings.json`, preserving other hooks/settings and saving a mode-0600 first backup before a change. It never edits project instructions or prompts.
- No prompt text, tool output, credentials or transcript contents are copied into the plugin database. Session IDs, bb thread IDs/titles, model IDs, project paths, timestamps and token counters are stored for local reporting.
- Notifications use bb's installed push-notifications plugin. No Telegram bot or webhook credentials are bundled; independently configured bb notification channels receive alerts.
- Disabling/unloading the plugin disables its local policy. The inert hook entries can remain in Claude's settings; remove only entries whose command contains `/bb-token-limiter/hook.cjs` (or the corresponding Windows path) for full cleanup. Do not restore an old settings backup over newer unrelated changes.
- Initial import is incremental; incomplete import and unreadable files are visible. Original transcript deletion does not delete previously collected counters.

The current native-hook policy path assumes one metered bb installation per OS home directory; separate OS users or container homes keep multiple instances isolated. The scanner does not follow symlinks. Log records larger than four MiB are skipped and flagged as partial coverage.

## CLI

```sh
bb token-limiter status --json
bb token-limiter refresh --json
bb plugin config token-limiter set contextWarn 80000
bb plugin config token-limiter set contextStop 100000
bb plugin config token-limiter set enforce false
```

## Development and verification

```sh
npm ci --include=dev
npm test
npm run typecheck
bb plugin build
```

Tests cover threshold transitions, disabled controls, stale/reset quota windows, real provider data parsing, native-hook blocking, compaction recovery, duplicate/copy accounting, partial log writes and nested subagent records. Tests use synthetic usage and credentials and do not call models.

MIT licensed. See [LICENSE](LICENSE). This is an independent community plugin, not an Anthropic or bb product.
