export const providerIds = ["claude-code", "codex", "acp-opencode"] as const;
export const canonicalProvider = (id: string) =>
  id === "opencode" ? "acp-opencode" : id;
export const isSupported = (id: string) =>
  providerIds.includes(canonicalProvider(id) as (typeof providerIds)[number]);
export const providerTitle = (id: string) =>
  canonicalProvider(id) === "acp-opencode"
    ? "OpenCode"
    : id === "codex"
      ? "Codex"
      : id === "claude-code"
        ? "Claude Code"
        : id;
export const supportsCompaction = (id: string) => isSupported(id);
export const enforcementFor = (
  p: { enforce: boolean; codexEnforce: boolean; opencodeEnforce: boolean },
  id: string,
) =>
  p.enforce &&
  (canonicalProvider(id) === "codex"
    ? p.codexEnforce
    : canonicalProvider(id) === "acp-opencode"
      ? p.opencodeEnforce
      : true);
