import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import { preserveSearch } from "@/lib/preserveSearch";
import {
  BRACKET_CHART,
  BRACKET_INTRO,
  CUTOFF_COVERAGE_CHART,
  CUTOFF_INTRO,
  CUTOFF_MISS_CHARTS,
  CUTOFF_MISS_HEADING,
  DISTRICT_LEDGER_HEADINGS,
  DISTRICT_LEDGER_LEAD,
  DISTRICT_LEDGER_LIMITS,
  PAYOUT_CARDS,
  POINTS_INTRO,
  POINTS_NOTE,
  PREDICTION_INTRO,
  PREDICTION_LINKS,
  PREDICTION_NOTES,
  PREDICTION_STEPS,
  SELECTION_CHART,
  STATUS_NOTES,
  STATUS_ROWS,
  STATUS_STRIP,
  STATUS_STRIP_LABEL,
  type ContentChart,
  type DistrictLedgerSectionId,
  type StatusKind,
} from "./districtLedgerContent.js";
import { BarChart, Flow } from "./methodologyGraphics.js";

const NOTE_CLASS = "text-role-small text-[var(--color-text-muted)]";

/** The Locks ledger's own chip classes, so a status looks here as it does there. */
const STATUS_CHIP: Record<StatusKind, string> = { locked: "lock-status-chip--locked", inRange: "lock-status-chip--in-range", outOfRange: "lock-status-chip--out-of-range", lockedOut: "lock-status-chip--locked-out" };

function Section({ id, children }: { id: DistrictLedgerSectionId; children: ReactNode }) {
  return (
    <section id={id} className="flex scroll-mt-4 flex-col gap-[var(--spacing-sm)]">
      <h2 className="text-role-heading">{DISTRICT_LEDGER_HEADINGS[id]}</h2>
      {children}
    </section>
  );
}

function Chart({ chart, testId }: { chart: ContentChart; testId?: string }) {
  return <BarChart groups={chart.groups} max={chart.max} caption={chart.caption} testId={testId} />;
}

/** A district as a row of teams, best first, with the cutoff between the two predictions. */
function StatusStrip() {
  return (
    <div role="img" aria-label={STATUS_STRIP_LABEL} className="flex items-stretch gap-[3px]">
      {STATUS_STRIP.map((segment) => (
        <div key={segment.kind} className={`flex gap-[3px] ${segment.kind === "outOfRange" ? "border-l-2 border-dashed border-[var(--color-text-primary)] pl-[5px]" : ""}`} style={{ flex: segment.teams }}>
          {Array.from({ length: segment.teams }, (_, index) => (
            <span key={index} className={`${STATUS_CHIP[segment.kind]} h-6 flex-1 rounded-sm! p-0! before:hidden`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** `/methodology/district-points`. All text and figures come from `districtLedgerContent.ts`. */
export function DistrictPointsPage() {
  return (
    <div className="flex max-w-[860px] flex-col gap-[var(--spacing-xl)]">
      <p className="text-role-body">{DISTRICT_LEDGER_LEAD}</p>

      <Section id="where-points-come-from">
        <p className="text-role-body">{POINTS_INTRO}</p>
        <Surface data-testid="district-points-payouts">
          <dl className="grid grid-cols-1 md:grid-cols-[150px_minmax(0,1fr)_auto]">
            {PAYOUT_CARDS.map((card) => (
              <div key={card.title} className="grid grid-cols-subgrid gap-x-[var(--spacing-md)] gap-y-[var(--spacing-xs)] border-t border-[var(--color-border)] p-[var(--spacing-md)] first:border-t-0 md:col-span-3 md:items-baseline md:py-[var(--spacing-sm)]">
                <dt className="font-semibold">{card.title}</dt>
                <dd className="flex flex-col gap-[var(--spacing-xs)] text-role-body">
                  <span>{card.rule}</span>
                  {card.bars !== undefined && (
                    <span className="grid w-fit grid-cols-[auto_auto] gap-x-[var(--spacing-md)] text-[var(--color-text-muted)]">
                      {card.bars.map((bar) => (
                        <span key={bar.label} className="contents">
                          <span>{bar.label}</span>
                          <span className="text-right font-semibold tabular-nums text-[var(--color-text-primary)]">{bar.display}</span>
                        </span>
                      ))}
                    </span>
                  )}
                </dd>
                <dd className={NOTE_CLASS}>{card.checked}</dd>
              </div>
            ))}
          </dl>
        </Surface>
        <p className={NOTE_CLASS}>{POINTS_NOTE}</p>
      </Section>

      <Section id="how-a-prediction-is-made">
        <p className="text-role-body">{PREDICTION_INTRO}</p>
        <Flow steps={PREDICTION_STEPS} testId="district-points-flow" />
        {PREDICTION_NOTES.map((note) => (
          <p key={note} className="text-role-body">
            {note}
          </p>
        ))}
        <div className="flex flex-wrap gap-x-[var(--spacing-lg)] gap-y-[var(--spacing-xs)]">
          {PREDICTION_LINKS.map((link) => (
            <Link key={link.to} to={link.to} search={preserveSearch} className="tap-target inline-flex items-center font-semibold text-[var(--color-accent)] hover:underline">
              {link.label}
            </Link>
          ))}
        </div>
      </Section>

      <Section id="what-each-status-means">
        <Surface className="flex flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)]" data-testid="district-points-statuses">
          <StatusStrip />
          <p className={NOTE_CLASS}>{STATUS_STRIP_LABEL}</p>
          <div className="grid grid-cols-1 gap-x-[var(--spacing-md)] gap-y-[var(--spacing-sm)] md:grid-cols-[auto_minmax(0,1fr)] md:items-baseline">
            {STATUS_ROWS.map((row) => (
              <div key={row.kind} className="contents">
                <span className={`lock-status-chip ${STATUS_CHIP[row.kind]} w-fit`}>{row.label}</span>
                <span className="text-role-body">{row.body}</span>
              </div>
            ))}
          </div>
        </Surface>
        {STATUS_NOTES.map((note) => (
          <p key={note} className="text-role-body">
            {note}
          </p>
        ))}
      </Section>

      <Section id="the-predicted-cutoff">
        {CUTOFF_INTRO.map((paragraph) => (
          <p key={paragraph} className="text-role-body">
            {paragraph}
          </p>
        ))}
        <div className="text-role-small font-semibold">{CUTOFF_MISS_HEADING}</div>
        <div className="grid grid-cols-1 gap-[var(--spacing-sm)] md:grid-cols-2" data-testid="district-points-cutoff-miss">
          {CUTOFF_MISS_CHARTS.map((chart) => (
            <Chart key={chart.groups[0]!.heading} chart={chart} />
          ))}
        </div>
        <Chart chart={CUTOFF_COVERAGE_CHART} testId="district-points-cutoff-coverage" />
      </Section>

      <Section id="how-close-the-parts-are">
        <Chart chart={SELECTION_CHART} testId="district-points-selection" />
        <p className="text-role-body">{BRACKET_INTRO}</p>
        <Chart chart={BRACKET_CHART} testId="district-points-bracket" />
      </Section>

      <Section id="what-it-leaves-out">
        <ul className="flex flex-col gap-[var(--spacing-xs)]" data-testid="district-points-limits">
          {DISTRICT_LEDGER_LIMITS.map((limit) => (
            <li key={limit.label} className="text-role-body">
              <span className="font-semibold">{limit.label}</span> {limit.detail}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
