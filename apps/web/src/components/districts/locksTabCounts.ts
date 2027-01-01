/**
 * The slot count each Locks tab prints beside its label. A mounted ledger reports
 * the Locked count its own chips print, so the label matches its table. A tab
 * that is not mounted counts from the artifact. `prequalified` never holds a
 * slot (see `packages/core/districts/locks.ts`).
 *
 * Reports are keyed by district so one district's count never prints over the
 * next while `keepPreviousData` still shows old rows.
 */
import type { DistrictArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import { championshipFieldLockedCount } from "../../../../../packages/client/locks/districtFieldOverlay.js";
import { locksTabSlotsText } from "./districtLedgerCopy.js";

export type LocksTier = "district" | "champ";

/** What a mounted ledger reports. */
export interface LocksTabLockedReport {
  readonly districtKey: string;
  readonly locked: number;
}

/** The latest report per tier, all for one district. */
export interface LocksTabReportedCounts {
  readonly districtKey?: string;
  readonly district?: number;
  readonly champ?: number;
}

export function mergeLocksTabReport(prev: LocksTabReportedCounts, tier: LocksTier, report: LocksTabLockedReport): LocksTabReportedCounts {
  const sameArtifact = prev.districtKey === report.districtKey;
  if (sameArtifact && prev[tier] === report.locked) return prev;
  const base: LocksTabReportedCounts = sameArtifact ? prev : { districtKey: report.districtKey };
  return { ...base, [tier]: report.locked };
}

function holdsSlot(status: DistrictArtifact["teams"][number]["districtLock"]["status"]): boolean {
  return status === "locked" || status === "lockedAward";
}

/** The counts from the artifact alone, for a tab whose ledger has not reported. */
export function locksTabFallbackCounts(artifact: DistrictArtifact, nowYear?: number): { readonly district: number; readonly champ: number } {
  const district = championshipFieldLockedCount(artifact, nowYear) ?? artifact.teams.filter((team) => holdsSlot(team.districtLock.status)).length;
  const champ = artifact.teams.filter((team) => holdsSlot(team.champLock.status)).length;
  return { district, champ };
}

/**
 * Falls back to a bare "N locked" when there is no published capacity or the
 * count exceeds it (a championship field can be larger than its slot count).
 */
export function locksTabCountText(locked: number, slots: number | null): string {
  if (slots !== null && locked > slots) return locksTabSlotsText(locked, null);
  return locksTabSlotsText(locked, slots);
}

export function locksTabCounts(
  artifact: DistrictArtifact | undefined,
  reported: LocksTabReportedCounts,
  nowYear?: number
): { readonly district: string; readonly champ: string } | undefined {
  if (artifact === undefined) return undefined;
  const fallback = locksTabFallbackCounts(artifact, nowYear);
  const fromLedger = reported.districtKey === artifact.districtKey ? reported : {};
  return {
    district: locksTabCountText(fromLedger.district ?? fallback.district, artifact.dcmpSlots),
    champ: locksTabCountText(fromLedger.champ ?? fallback.champ, artifact.cmpSlots),
  };
}
