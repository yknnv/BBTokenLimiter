import type { Account } from "./accounts";
export type DetailFilter = {
  threadId: string | null;
  accountId: string | null;
  provider: string | null;
  includeUnattributed: boolean;
};
export const emptyFilter: DetailFilter = {
  threadId: null,
  accountId: null,
  provider: null,
  includeUnattributed: false,
};
/** Unknown account attribution is explicit; current credentials never relabel historical usage. */
export function callScope(f: DetailFilter, accounts: Account[]) {
  const terms: string[] = [],
    args: unknown[] = [];
  if (f.threadId === "unmapped")
    terms.push(
      "NOT EXISTS(SELECT 1 FROM session_threads s WHERE s.session=c.session)",
    );
  else if (f.threadId) {
    terms.push(
      "EXISTS(SELECT 1 FROM session_threads s WHERE s.session=c.session AND s.thread=?)",
    );
    args.push(f.threadId);
  }
  if (f.provider) {
    terms.push("c.provider=?");
    args.push(f.provider);
  }
  if (f.accountId === "unknown") terms.push("c.account_id IS NULL");
  else if (f.accountId) {
    const account = accounts.find((a) => a.id === f.accountId);
    if (!account) terms.push("0");
    else {
      terms.push(
        f.includeUnattributed
          ? "(c.account_id=? OR (c.account_id IS NULL AND c.provider=?))"
          : "c.account_id=?",
      );
      args.push(account.id);
      if (f.includeUnattributed) args.push(account.provider);
    }
  }
  return {
    where: terms.length ? terms.join(" AND ") : "1",
    args,
    scoped: !!(f.threadId || f.accountId || f.provider),
  };
}
