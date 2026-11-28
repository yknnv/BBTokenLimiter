# Token Limiter

See where Claude Code tokens go and set your own warning and stop thresholds.

- Context, subscription percentages, rolling 24-hour tokens and per-session request counts.
- Input/cache/output breakdown and native-subagent accounting.
- Individual accounting keys for separate bb installations or container homes.
- A dashboard, session list, event journal, bb notifications and editable settings.

Subscription percentages are reported by Claude when available; they are never guessed from tokens. The threshold guard can stop future work, but already-dispatched calls can finish. Initial support is Claude Code. No credentials are bundled or shared between installations.

Read the README for platform coverage, privacy, stopping semantics and multi-container setup.
