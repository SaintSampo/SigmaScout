/**
 * Rescales a carried EPA rating from last season's points to this season's. The new scale is
 * estimated from this season's own alliance scores, so a team first seen before there are enough
 * of them is never rescaled. That keeps the replay walk forward.
 */

/**
 * Weight, in observations, of the prior season seed in `allianceScoreStats`. Small on purpose: the
 * point scale changes between seasons, so new data must take over early. `cleanSeasonMean`
 * unwinds this seed.
 */
export const EPA_SCORE_SD_SEED_COUNT = 50;

/**
 * Alliance scores needed before carried ratings are rescaled. Chosen by ablation with no held out
 * check: `data/diagnostics/epa-deviation-ablation.json`.
 */
export const EPA_CARRY_RESCALE_MIN_OBS = 250;

/**
 * The mean of the season's real scores, with the prior seed removed. `null` when there are too few
 * or an input is not finite.
 */
export function cleanSeasonMean(
  stats: { readonly count: number; readonly mean: number },
  seedMean: number,
  seedCount: number = EPA_SCORE_SD_SEED_COUNT,
  minRealObs: number = EPA_CARRY_RESCALE_MIN_OBS
): number | null {
  if (!Number.isFinite(seedMean) || !Number.isFinite(stats.mean) || !Number.isFinite(stats.count)) return null;
  const realCount = stats.count - seedCount;
  if (realCount < minRealObs || realCount <= 0) return null;
  const mean = (stats.mean * stats.count - seedMean * seedCount) / realCount;
  return Number.isFinite(mean) ? mean : null;
}

/**
 * How many of this season's points one of last season's is worth. `deferred` means it could not be
 * trusted, so the ratio is 1.
 */
export function carryRescaleRatio(
  cleanSeasonMeanValue: number | null,
  seedMean: number
): { ratio: number; deferred: boolean } {
  if (cleanSeasonMeanValue === null) return { ratio: 1, deferred: true };
  if (!Number.isFinite(seedMean) || seedMean <= 0) return { ratio: 1, deferred: true };
  if (!Number.isFinite(cleanSeasonMeanValue) || cleanSeasonMeanValue <= 0) return { ratio: 1, deferred: true };
  const ratio = cleanSeasonMeanValue / seedMean;
  if (!Number.isFinite(ratio) || ratio <= 0) return { ratio: 1, deferred: true };
  return { ratio, deferred: false };
}

/** A pinned zero component (`adjust`) stays zero. */
export function rescaleComponents(
  components: Readonly<Record<string, number>>,
  ratio: number
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(components)) out[name] = value * ratio;
  return out;
}

/** Shared by both materializers so they always touch the same teams. */
function pendingTeamsToMaterialize(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[],
  pending: ReadonlySet<string>
): string[] {
  const touched: string[] = [];
  for (const team of teams) {
    if (!pending.has(team)) continue;
    if (!teamComponents.has(team)) continue;
    touched.push(team);
  }
  return touched;
}

/**
 * Rescales the pending teams among `teams`, without mutating the input. Returns a copy of the whole
 * map, which `update` needs. Read only callers should use `materializePendingTeamsScoped`.
 */
export function materializePendingTeams(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[],
  pending: ReadonlySet<string>,
  ratio: number
): { teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>; touched: string[] } {
  const touched = pendingTeamsToMaterialize(teamComponents, teams, pending);
  if (touched.length === 0) return { teamComponents, touched };
  const next = new Map(teamComponents);
  for (const team of touched) next.set(team, rescaleComponents(next.get(team)!, ratio));
  return { teamComponents: next, touched };
}

/**
 * Same result for `teams`, but the map holds only their entries, so never store it as state. It
 * avoids copying the whole state on every `predict`, which dominated presim time.
 */
export function materializePendingTeamsScoped(
  teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>,
  teams: readonly string[],
  pending: ReadonlySet<string>,
  ratio: number
): { teamComponents: ReadonlyMap<string, Readonly<Record<string, number>>>; touched: string[] } {
  const touched = pendingTeamsToMaterialize(teamComponents, teams, pending);
  if (touched.length === 0) return { teamComponents, touched };
  const next = new Map<string, Readonly<Record<string, number>>>();
  for (const team of teams) {
    const components = teamComponents.get(team);
    if (components !== undefined) next.set(team, components);
  }
  for (const team of touched) next.set(team, rescaleComponents(next.get(team)!, ratio));
  return { teamComponents: next, touched };
}
