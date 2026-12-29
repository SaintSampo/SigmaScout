import { Link } from "@tanstack/react-router";
import type { TeamSearch } from "../../lib/searchParams.js";

/** Shared props. `nickname` may be `""`; the components fall back to `Team {teamNumber}`. */
export interface TeamStateProps {
  teamNumber: number;
  nickname: string;
  year: number;
    /** Undefined or empty when unknown. */
  activeYears?: readonly number[];
}

function displayNickname(nickname: string, teamNumber: number): string {
  return nickname === "" ? `Team ${teamNumber}` : nickname;
}

/** A year the team did not play. Links to active years instead of redirecting. */
export function YearMismatchEmptyState({ teamNumber, nickname, year, activeYears }: TeamStateProps) {
  const name = displayNickname(nickname, teamNumber);
  const hasActiveYears = activeYears !== undefined && activeYears.length > 0;

  return (
    <div className="flex flex-col items-center gap-[var(--spacing-sm)] px-[var(--spacing-lg)] py-[var(--spacing-2xl)] text-center">
      <p className="text-role-heading text-[var(--color-text-primary)]">{`${name} didn't compete in ${year}`}</p>
      {hasActiveYears && (
        <p className="text-role-body text-[var(--color-text-muted)]">
          {"This team's active seasons: "}
          <span className="inline-flex flex-wrap justify-center gap-[var(--spacing-sm)]">
            {activeYears.map((activeYear) => (
              <Link
                key={activeYear}
                to="/team/$teamNumber"
                from="/team/$teamNumber"
                params={{ teamNumber: String(teamNumber) }}
                search={(prev: TeamSearch) => ({ ...prev, year: activeYear })}
                className="text-[var(--color-accent)] underline-offset-2 hover:underline"
              >
                {activeYear}
              </Link>
            ))}
          </span>
        </p>
      )}
    </div>
  );
}

/** A year with no events: a data gap, so the copy must not say the team did not compete. No Retry: the fetch worked. */
export function NoEventDataState({ teamNumber, nickname, year }: TeamStateProps) {
  const name = displayNickname(nickname, teamNumber);

  return (
    <div className="flex flex-col items-center gap-[var(--spacing-sm)] px-[var(--spacing-lg)] py-[var(--spacing-2xl)] text-center">
      <p className="text-role-heading text-[var(--color-text-primary)]">{`No event data for ${name} in ${year} yet.`}</p>
      <p className="text-role-body text-[var(--color-text-muted)]">This usually means results haven't published yet. Check back shortly.</p>
    </div>
  );
}
