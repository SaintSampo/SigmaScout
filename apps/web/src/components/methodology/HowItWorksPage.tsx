import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Rating } from "@/components/kit/Rating";
import { StatusChip } from "@/components/kit/StatusChip";
import { Surface } from "@/components/kit/Surface";
import { Skeleton } from "@/components/ui/skeleton";
import { preserveSearch } from "@/lib/preserveSearch";
import { COMPARE_SEASONS, compareQueryOptions } from "../../lib/api/compare.js";
import { MethodologyCards } from "./MethodologyCards.js";
import {
  HOW_ACCURACY_HEADING,
  HOW_ACCURACY_LINK,
  HOW_DEEPER_HEADING,
  HOW_EXAMPLE,
  HOW_RED_WEIGHTED,
  HOW_RED_WEIGHTED_SUM,
  HOW_STEPS,
} from "./howItWorksContent.js";

type Side = "red" | "blue";
const INK: Record<Side, string> = { red: "var(--alliance-red)", blue: "var(--alliance-blue)" };
const SOFT: Record<Side, string> = { red: "var(--alliance-red-soft)", blue: "var(--alliance-blue-soft)" };

/** One scale for every robot bar, and one for every alliance bar, so bars on the same figure compare. */
const ROBOT_AXIS_MAX = 130;
const ALLIANCE_AXIS_MAX = 300;

function percent(value: number, max: number): number {
  return Math.max(0, Math.min(100, (value / max) * 100));
}

/** The soft bar is the expected range, the line the best guess, the ring the real score: the same marks a match row uses. */
function Marks({ side, top, value, sd, actual, max, guess = true }: { side: Side; top: number; value: number; sd: number; actual?: number; max: number; guess?: boolean }) {
  const low = percent(value - sd, max);
  return (
    <>
      <div className="absolute h-2 rounded" style={{ top: top + 3, left: `${low}%`, width: `${percent(value + sd, max) - low}%`, background: SOFT[side] }} />
      {guess && <div className="absolute h-3.5 w-0.5 -translate-x-1/2" style={{ top, left: `${percent(value, max)}%`, background: INK[side] }} />}
      {actual !== undefined && <div className="absolute size-3 -translate-x-1/2 rounded-full bg-white" style={{ top: top + 1, left: `${percent(actual, max)}%`, border: `3px solid ${INK[side]}` }} />}
    </>
  );
}

function Axis({ max, className }: { max: number; className?: string }) {
  return (
    <div className={`flex justify-between text-[12px] text-[var(--color-text-muted)] ${className ?? ""}`}>
      <span>0</span>
      <span>{max / 2}</span>
      <span>{max} points</span>
    </div>
  );
}

function Step({ number, heading, body, note, children }: { number?: number; heading: string; body: ReactNode; note?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-[var(--spacing-sm)]">
      <div className="flex items-center gap-[var(--spacing-sm)]">
        {number !== undefined && (
          <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-[14px] font-semibold text-white">
            {number}
          </span>
        )}
        <h2 className="text-role-heading">{heading}</h2>
      </div>
      <p className="text-role-body">{body}</p>
      {children}
      {note !== undefined && <p className="text-[13px] text-[var(--color-text-muted)]">{note}</p>}
    </section>
  );
}

function AllianceBars({ showActual }: { showActual: boolean }) {
  const { red, blue } = HOW_EXAMPLE;
  const range = (side: { predicted: number; bandSd: number }) => `${Math.round(side.predicted - side.bandSd)} and ${Math.round(side.predicted + side.bandSd)}`;
  const label = showActual
    ? `Red scored ${red.actual} and blue scored ${blue.actual}, both inside their bars`
    : `Red expected between ${range(red)}, blue between ${range(blue)}`;
  return (
    <>
      <div role="img" aria-label={label} className="relative h-[34px] rounded-md bg-[var(--color-bg-page)]">
        <Marks side="red" top={2} value={red.predicted} sd={red.bandSd} actual={showActual ? red.actual : undefined} max={ALLIANCE_AXIS_MAX} guess={!showActual} />
        <Marks side="blue" top={17} value={blue.predicted} sd={blue.bandSd} actual={showActual ? blue.actual : undefined} max={ALLIANCE_AXIS_MAX} guess={!showActual} />
      </div>
      <Axis max={ALLIANCE_AXIS_MAX} />
    </>
  );
}

/** Winner accuracy for the newest scored season, one bar per algorithm. It reads the same small file the accuracy page reads. */
function Accuracy() {
  const season = COMPARE_SEASONS.at(-1);
  const query = useQuery({ ...compareQueryOptions({ year: season ?? 0 }), enabled: season !== undefined });
  // A season with nothing scored yet publishes no accuracy, and gets no bar.
  const slices = (query.data?.slices ?? [])
    .flatMap((slice) => (slice.compLevelView === "combined" && slice.winnerAccuracy !== null ? [{ ...slice, winnerAccuracy: slice.winnerAccuracy }] : []))
    .sort((a, b) => b.winnerAccuracy - a.winnerAccuracy);
  const matches = slices[0]?.scoredCount;

  return (
    <Step
      heading={HOW_ACCURACY_HEADING}
      body={matches === undefined ? `Winner picked correctly in ${season ?? ""}.` : `Winner picked correctly in ${season ?? ""}, across ${matches.toLocaleString()} matches.`}
    >
      {query.isPending && season !== undefined ? (
        <Skeleton className="h-[104px] w-full" />
      ) : (
        slices.length > 0 && (
          <Surface data-testid="how-accuracy" className="grid grid-cols-[40px_minmax(0,1fr)_52px] items-center gap-x-[var(--spacing-sm)] gap-y-[var(--spacing-sm)] p-[var(--spacing-md)]">
            {slices.map((slice) => {
              const lead = slice.algorithmId === "spr";
              return (
                <div key={slice.algorithmId} className={`contents ${lead ? "font-semibold" : ""}`}>
                  <span>{slice.algorithmId.toUpperCase()}</span>
                  <span className="h-3 rounded-full bg-[var(--color-bg-inset)]">
                    <span className="block h-3 rounded-full" style={{ width: `${slice.winnerAccuracy * 100}%`, background: lead ? "var(--color-accent)" : "var(--loser-ink)" }} />
                  </span>
                  <span className="text-right tabular-nums">{(slice.winnerAccuracy * 100).toFixed(1)}%</span>
                </div>
              );
            })}
          </Surface>
        )
      )}
      <Link to="/methodology/compare" search={preserveSearch} className="tap-target inline-flex items-center font-semibold text-[var(--color-accent)] hover:underline">
        {HOW_ACCURACY_LINK}
      </Link>
    </Step>
  );
}

/**
 * The How it works page: one real match walked through in four steps, then
 * how often the calls are right, then the deeper pages. The example's figures
 * are fixed in `howItWorksContent.ts`; only the accuracy bars are fetched.
 */
export function HowItWorksPage() {
  const { red, blue } = HOW_EXAMPLE;
  return (
    <div className="flex max-w-[720px] flex-col gap-[var(--spacing-xl)]">
      <Step number={1} heading={HOW_STEPS.rating.heading} body={HOW_STEPS.rating.body} note={HOW_STEPS.rating.note}>
        <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
          {HOW_EXAMPLE.redRobots.map((robot) => (
            <div key={robot.number} className="grid grid-cols-[124px_minmax(0,1fr)] items-center gap-[var(--spacing-sm)]">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-[14px]">
                  <span className="font-semibold tabular-nums">{robot.number}</span> <span className="text-[var(--color-text-muted)]">{robot.name}</span>
                </span>
                <Rating value={robot.rating} sigma={robot.sigma} />
              </div>
              <div aria-hidden="true" className="relative h-5 rounded bg-[var(--color-bg-page)]">
                <Marks side="red" top={3} value={robot.rating} sd={robot.sigma} max={ROBOT_AXIS_MAX} />
              </div>
            </div>
          ))}
          <Axis max={ROBOT_AXIS_MAX} className="pl-[132px]" />
        </Surface>
      </Step>

      <Step number={2} heading={HOW_STEPS.score.heading} body={HOW_STEPS.score.body} note={HOW_STEPS.score.note}>
        <Surface className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)] p-[var(--spacing-md)] tabular-nums">
          {HOW_RED_WEIGHTED.map((robot) => (
            <div key={robot.number} className="contents">
              <span>{robot.name}</span>
              <span className="text-[var(--color-text-muted)]">
                {Math.round(robot.rating)} × {robot.weight.toFixed(2)}
              </span>
              <span className="text-right font-semibold">{Math.round(robot.counted)}</span>
            </div>
          ))}
          <span className="col-span-2 border-t border-[var(--color-border)] pt-[var(--spacing-xs)] font-semibold">Together, for Red</span>
          <span className="border-t border-[var(--color-border)] pt-[var(--spacing-xs)] text-right font-semibold" style={{ color: INK.red }}>
            {Math.round(HOW_RED_WEIGHTED_SUM)}
          </span>
        </Surface>
      </Step>

      <Step number={3} heading={HOW_STEPS.range.heading} body={HOW_STEPS.range.body} note={HOW_STEPS.range.note}>
        <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
          <div className="flex justify-between">
            <span>
              <span className="font-semibold" style={{ color: INK.red }}>Red</span> <Rating value={red.predicted} sigma={red.bandSd} />
            </span>
            <span>
              <span className="font-semibold" style={{ color: INK.blue }}>Blue</span> <Rating value={blue.predicted} sigma={blue.bandSd} />
            </span>
          </div>
          <AllianceBars showActual={false} />
        </Surface>
      </Step>

      <Step number={4} heading={HOW_STEPS.call.heading} body={HOW_STEPS.call.body}>
        <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
          <div className="flex items-center justify-between">
            <span className="font-semibold">What happened</span>
            <StatusChip tone="positive" proven>
              Call was right
            </StatusChip>
          </div>
          <AllianceBars showActual />
          <div>
            Red <span className="font-semibold">{red.actual}</span>, Blue <span className="font-semibold">{blue.actual}</span>. {HOW_STEPS.call.note}
          </div>
        </Surface>
      </Step>

      <Accuracy />

      <section className="flex flex-col gap-[var(--spacing-sm)]">
        <h2 className="text-role-heading">{HOW_DEEPER_HEADING}</h2>
        <MethodologyCards />
      </section>
    </div>
  );
}
