import { providerTitle } from "./providers";
export type ThreadSortKey =
  "title" | "provider" | "calls" | "tokens" | "output" | "context";
export type ThreadSort = { key: ThreadSortKey; direction: "asc" | "desc" };
export function sortThreads<T extends { id: string; [key: string]: any }>(
  rows: T[],
  sort: ThreadSort,
  period: string,
  language: string,
): T[] {
  const value = (r: T): string | number | null =>
    sort.key === "title"
      ? r.title || ""
      : sort.key === "provider"
        ? providerTitle(r.provider || "claude-code")
        : sort.key === "calls"
          ? period === "day"
            ? r.dayCalls
            : r.calls
          : sort.key === "tokens"
            ? period === "day"
              ? r.dayTotal
              : r.total
            : sort.key === "output"
              ? period === "day"
                ? r.dayOutput
                : r.output
              : r.context;
  return [...rows].sort((a, b) => {
    const av = value(a),
      bv = value(b);
    if (av == null || bv == null)
      return av == null && bv == null
        ? a.id.localeCompare(b.id)
        : av == null
          ? 1
          : -1;
    const result =
      typeof av === "string" && typeof bv === "string"
        ? av.localeCompare(bv, language, { numeric: true, sensitivity: "base" })
        : Number(av) - Number(bv);
    return (
      (sort.direction === "asc" ? result : -result) || a.id.localeCompare(b.id)
    );
  });
}
