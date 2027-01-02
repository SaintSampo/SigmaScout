import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { isRealTeamKey, TEAM_KEY_PREFIX } from "../../../../../packages/client/teamKey.js";
import type { PublishedAlgorithmId } from "../../../../../packages/wire/publishedAlgorithms.js";

/**
 * How a team is named on a page: `254`, or `971B` for a second robot at an
 * offseason event. A second robot's published number is its parent's, so the
 * label always comes from the key.
 */
export function teamLabel(teamKey: string): string {
  return teamKey.startsWith(TEAM_KEY_PREFIX) ? teamKey.slice(TEAM_KEY_PREFIX.length) : teamKey;
}

/** A team's name for a row. A second robot is published with no name of its own. */
export function teamNickname(teamKey: string, nickname: string | undefined): string {
  return (nickname ?? "") === "" && !isRealTeamKey(teamKey) ? "Second robot" : (nickname ?? "");
}

/** Said in the tooltip of a name that is not a link. */
export const SECOND_ROBOT_NOTE = "A second robot. It has no team page.";

/** A team's name, linked to its page. A second robot has no page, so it is plain text. */
export function TeamLink({ teamKey, season, algorithm, className, title, children }: { teamKey: string; season: number; algorithm: PublishedAlgorithmId; className?: string; title?: string; children?: ReactNode }) {
  const label = teamLabel(teamKey);
  if (!isRealTeamKey(teamKey)) {
    return (
      <span data-testid={`team-unlinked-${teamKey}`} title={title ?? SECOND_ROBOT_NOTE} className={className}>
        {children ?? label}
      </span>
    );
  }
  return (
    <Link to="/team/$teamNumber" params={{ teamNumber: label }} search={{ year: season, algorithm, tab: "overview" }} title={title} className={className}>
      {children ?? label}
    </Link>
  );
}
