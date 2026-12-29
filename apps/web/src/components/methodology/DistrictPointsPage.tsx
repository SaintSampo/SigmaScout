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
  PAYOUT_AXIS_MAX,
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
import { BarChart, FactCard, Flow } from "./methodologyGraphics.js";

const NOTE_CLASS = "text-[13px] text-[var(--color-text-muted)]";

/** The Locks pages' own status colours. The two predictions are plain: only a guarantee gets a colour. */
const STATUS_STYLE: Record<StatusKind, { background: string; color: string }> = {
  locked: { background: "var(--lock-status-locked-bg)", color: "var(--lock-status-locked-fg)" },
  inRange: { background: "var(--color-bg-inset)", color: "var(--color-text-primary)" },
  outOfRange: { background: "var(--color-bg-inset)", color: "var(--color-text-muted)" },
  lockedOut: { background: "var(--lock-status-eliminated-bg)", color: "var(--lock-status-eliminated-fg)" },
};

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

function StatusChipLabel({ kind, children }: { kind: StatusKind; children: ReactNode }) {
  return (
    <span className="inline-flex w-fit rounded-full px-2 py-0.5 text-[12px] leading-[1.5] font-semibold whitespace-nowrap" style={STATUS_STYLE[kind]}>
      {children}
    </span>
  );
}

/** A district as a row of teams, best first, with the cutoff between the two predictions. */
function StatusStrip() {
  return (
    <div role="img" aria-label={STATUS_STRIP_LABEL} className="flex items-stretch gap-[3px]">
      {STATUS_STRIP.map((segment) => (
        <div key={segment.kind} className={`flex gap-[3px] ${segment.kind === "outOfRange" ? "border-l-2 border-dashed border-[var(--color-text-primary)] pl-[5px]" : ""}`} style={{ flex: segment.teams }}>
          {Array.from({ length: segment.teams }, (_, index) => (
            <span key={index} className="h-6 flex-1 rounded-sm" style={{ background: STATUS_STYLE[segment.kind].background, border: `1px solid ${STATUS_STYLE[segment.kind].color}` }} />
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
        <div className="grid grid-cols-1 gap-[var(--spacing-sm)] md:grid-cols-2" data-testid="district-points-payouts">
          {PAYOUT_CARDS.map((card) => (
            <FactCard key={card.title} title={card.title} note={`Checked: ${card.checked}`}>
              <span className="text-[14px] text-[var(--color-text-muted)]">{card.rule}</span>
              {card.bars !== undefined && (
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(72px,38%)_24px] items-center gap-x-[var(--spacing-sm)] gap-y-[6px]">
                  {card.bars.map((bar) => (
                    <div key={bar.label} className="contents">
                      <span className="text-[14px] leading-tight">{bar.label}</span>
                      <span aria-hidden="true" className="h-3 rounded-full bg-[var(--color-bg-inset)]">
                        <span className="block h-3 rounded-full bg-[var(--loser-ink)]" style={{ width: `${(bar.value / PAYOUT_AXIS_MAX) * 100}%`, minWidth: 3 }} />
                      </span>
                      <span className="text-right text-[14px] font-semibold tabular-nums">{bar.display}</span>
                    </div>
                  ))}
                </div>
              )}
            </FactCard>
          ))}
        </div>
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
                <StatusChipLabel kind={row.kind}>{row.label}</StatusChipLabel>
                <span className="text-[14px]">{row.body}</span>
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
        <div className="text-[13px] font-semibold">{CUTOFF_MISS_HEADING}</div>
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
