import type { ReactNode } from "react";
import { Rating } from "@/components/kit/Rating";
import { Surface } from "@/components/kit/Surface";
import { SIM_GEOMETRY, histBarExtent, medianTickLeft, rankBandExtent } from "@/lib/simAxis";
import { histBarHeight } from "../event/rankRows.js";
import { bonusRpForSeason } from "@/lib/bonusRp";
import { BonusRpDots } from "../team/BonusRpDots.js";
import { CallBadge } from "../team/MatchTable.js";
import { LockStatusChip } from "../districts/LockStatusChip.js";
import { ALLIANCE_INK, Marks } from "./methodologyGraphics.js";
import {
  READING_BONUS_EXAMPLE,
  READING_BONUS_ROWS,
  READING_CALL_ROWS,
  READING_CALL_EXAMPLE,
  READING_CARDS,
  READING_LEAD,
  READING_LOCKS_ROWS,
  READING_MATCH_EXAMPLE,
  READING_OFFICIAL_LABEL,
  READING_RANK_EXAMPLE,
  READING_RATING_EXAMPLE,
  READING_TIER_ROWS,
  type ReadingCardId,
  type ReadingRow,
} from "./readingContent.js";

const MUTED = "text-role-small text-[var(--color-text-muted)]";

/** Term and meaning pairs. The term column sizes to its longest word so the meanings line up. */
function Rows({ rows, term }: { rows: readonly ReadingRow[]; term?: (row: ReadingRow, index: number) => ReactNode }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)]">
      {rows.map((row, index) => (
        <div key={row.term} className="contents">
          <dt className="font-semibold">{term?.(row, index) ?? row.term}</dt>
          <dd className="text-role-body">{row.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

function MatchRowGraphic() {
  const { red, blue, axisMax, label } = READING_MATCH_EXAMPLE;
  return (
    <div role="img" aria-label={label} className="relative h-[34px] w-full max-w-[420px] rounded-md bg-[var(--color-bg-page)]">
      <Marks side="red" top={2} value={red.predicted} sd={red.sd} actual={red.actual} max={axisMax} />
      <Marks side="blue" top={17} value={blue.predicted} sd={blue.sd} actual={blue.actual} max={axisMax} />
    </div>
  );
}

const CALL_BADGES = [
  <CallBadge key="hit" played coldStart={false} winnerCorrect />,
  <CallBadge key="miss" played coldStart={false} winnerCorrect={false} />,
  <CallBadge key="none" played coldStart winnerCorrect={false} />,
];

function CallGraphic() {
  const { said, side, percent } = READING_CALL_EXAMPLE;
  return (
    <>
      <div className="flex items-center gap-[var(--spacing-sm)]">
        <span className={MUTED}>
          {said}{" "}
          <span className="font-semibold" style={{ color: ALLIANCE_INK.blue }}>
            {side} {percent}%
          </span>
        </span>
        {CALL_BADGES[0]}
      </div>
      <Rows rows={READING_CALL_ROWS} term={(row, index) => <MarkTerm mark={CALL_BADGES[index]} term={row.term} />} />
    </>
  );
}

/** A mark drawn as the term, with its name beside it where there is room. */
function MarkTerm({ mark, term }: { mark: ReactNode; term: string }) {
  return (
    <span className="inline-flex items-center gap-[var(--spacing-sm)]">
      {mark}
      <span className="sr-only md:not-sr-only">{term}</span>
    </span>
  );
}

function BonusGraphic() {
  const { season, earned, chances, afterLabel, beforeLabel } = READING_BONUS_EXAMPLE;
  const letter = bonusRpForSeason(season)[0]?.letter;
  return (
    <>
      <div className={`grid w-fit grid-cols-[auto_auto] items-center gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)] ${MUTED}`}>
        <span>{afterLabel}</span>
        <BonusRpDots season={season} side="red" kind="actual" matchKey="reading-after" states={earned} applicable />
        <span>{beforeLabel}</span>
        <BonusRpDots season={season} side="blue" kind="predicted" matchKey="reading-before" probabilities={chances} applicable />
      </div>
      <Rows
        rows={READING_BONUS_ROWS}
        term={(row, index) => (
          <MarkTerm
            term={row.term}
            mark={
              <span aria-hidden="true" className={`bonus-dot bonus-dot--red ${READING_BONUS_ROWS[index]!.dot}`}>
                {letter}
              </span>
            }
          />
        )}
      />
    </>
  );
}

/** One Simulation tab row, drawn with that tab's own geometry and classes. */
function RankGraphic() {
  const { teamCount, histogram, p10, p90, median, label } = READING_RANK_EXAMPLE;
  const plotW = 240;
  const maxBin = Math.max(...histogram);
  const band = rankBandExtent(p10, p90, teamCount, plotW);
  return (
    <div role="img" aria-label={label} className="relative" style={{ width: plotW, height: SIM_GEOMETRY.ROW_PLOT_H }}>
      {histogram.map((count, index) => {
        if (count <= 0) return null;
        const extent = histBarExtent(index + 1, teamCount, plotW);
        return <div key={index} className="sim-hist-bar absolute bottom-0" style={{ left: extent.left, width: extent.width, height: histBarHeight(count, maxBin) }} />;
      })}
      <div className="sim-band-overlay absolute top-0" style={{ left: band.left, width: band.width, height: SIM_GEOMETRY.ROW_PLOT_H }} />
      <div className="sim-median-tick absolute top-0" style={{ left: medianTickLeft(median, teamCount, plotW), width: SIM_GEOMETRY.MEDIAN_TICK_W, height: SIM_GEOMETRY.ROW_PLOT_H }} />
    </div>
  );
}

/** The real thing, drawn small, for each card. A card with `rows` but no entry here prints them as plain pairs. */
const GRAPHICS: Partial<Record<ReadingCardId, () => ReactNode>> = {
  rating: () => <Rating size="hero" value={READING_RATING_EXAMPLE.rating} sigma={READING_RATING_EXAMPLE.sigma} />,
  tiers: () => (
    <table className="w-fit border-separate border-spacing-x-[var(--spacing-md)] border-spacing-y-[var(--spacing-xs)] -mx-[var(--spacing-md)]">
      <tbody>
        {READING_TIER_ROWS.map((row) => (
          <tr key={row.tier}>
            <td>
              <span className={`metric-tier metric-tier--${row.tier} whitespace-nowrap`}>{row.key}</span>
            </td>
            <th scope="row" className="text-left font-semibold">
              {row.name}
            </th>
            <td className="text-role-body">{row.share}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ),
  "match-row": () => <MatchRowGraphic />,
  "the-call": () => <CallGraphic />,
  "bonus-points": () => <BonusGraphic />,
  "official-rating": () => (
    <div className="flex flex-col gap-0.5">
      <span className="text-role-label text-[var(--color-text-muted)]">{READING_OFFICIAL_LABEL}</span>
      <Rating size="hero" value={READING_RATING_EXAMPLE.rating} sigma={READING_RATING_EXAMPLE.sigma} />
    </div>
  ),
  "rank-simulation": () => <RankGraphic />,
  "locks-status": () => <Rows rows={READING_LOCKS_ROWS} term={(_, index) => <LockStatusChip status={READING_LOCKS_ROWS[index]!.chip}>{READING_LOCKS_ROWS[index]!.term}</LockStatusChip>} />,
};

/** `/methodology/reading`. All text comes from `readingContent.ts`. Each card's id is a URL hash. */
export function ReadingPage() {
  return (
    <div className="flex max-w-[720px] flex-col gap-[var(--spacing-md)]">
      <p className="text-role-body">{READING_LEAD}</p>
      {READING_CARDS.map((card) => (
        <section key={card.id} id={card.id} data-testid={`reading-card-${card.id}`} className="scroll-mt-4">
          <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
            <h2 className="text-role-heading">{card.title}</h2>
            {GRAPHICS[card.id]?.()}
            {card.rows !== undefined && <Rows rows={card.rows} />}
            {card.sentences.map((sentence) => (
              <p key={sentence} className="text-role-body">
                {sentence}
              </p>
            ))}
          </Surface>
        </section>
      ))}
    </div>
  );
}
