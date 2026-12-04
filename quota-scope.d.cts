import type { Quota, Window } from "./domain";
export function windowScope(window: Window): string | null;
export function modelMatches(
  scope: string | null,
  model: string | null | undefined,
): boolean;
export function filterQuota(
  quota: Quota,
  model: string | null | undefined,
): Quota;

export function modelFamily(model: string | null | undefined): string | null;
