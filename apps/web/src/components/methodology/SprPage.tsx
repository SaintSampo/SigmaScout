import type { ReactNode } from "react";
import { Surface } from "@/components/kit/Surface";
import { BarChart } from "./methodologyGraphics.js";
import {
  SPR_LEAD,
  SPR_MATCH_BANDS,
  SPR_RANGE_EXAMPLE,
  SPR_RANGE_LABEL,
  SPR_SECTIONS,
  SPR_WEIGHT_CHART,
  type SprSectionId,
} from "./sprContent.js";

const GRAPHIC_CLASS = "w-full max-w-[520px]";
const TRACK_CLASS = "relative rounded-md bg-[var(--color-bg-page)]";

/** An expected range with its best guess line, as on a match row. Positions are percent of the track. */
function Band({ top, from, to, soft, ink }: { top: number; from: number; to: number; soft: string; ink: string }) {
  return (
    <>
      <div className="absolute h-2 rounded" style={{ top: top + 3, left: `${from}%`, width: `${to - from}%`, background: soft }} />
      <div className="absolute h-3.5 w-0.5 -translate-x-1/2" style={{ top, left: `${(from + to) / 2}%`, background: ink }} />
    </>
  );
}

/** The track's ends, chosen so the example band fills the middle half. */
const RANGE_AXIS = { min: 40, max: 80 };

function RangeGraphic() {
  const { rating, sigma } = SPR_RANGE_EXAMPLE;
  const at = (value: number) => ((value - RANGE_AXIS.min) / (RANGE_AXIS.max - RANGE_AXIS.min)) * 100;
  return (
    <Surface data-testid="spr-range" className={`${GRAPHIC_CLASS} flex flex-col gap-1 p-[var(--spacing-md)]`}>
      <div role="img" aria-label={SPR_RANGE_LABEL} className={`${TRACK_CLASS} h-[18px]`}>
        <Band top={2} from={at(rating - sigma)} to={at(rating + sigma)} soft="var(--loser-ink)" ink="var(--color-text-primary)" />
      </div>
      <div aria-hidden="true" className="relative h-4 text-role-caption tabular-nums text-[var(--color-text-muted)]">
        {[rating - sigma, rating, rating + sigma].map((value) => (
          <span key={value} className={`absolute -translate-x-1/2 ${value === rating ? "font-semibold text-[var(--color-text-primary)]" : ""}`} style={{ left: `${at(value)}%` }}>
            {value}
          </span>
        ))}
      </div>
    </Surface>
  );
}

function MatchBandsGraphic() {
  return (
    <figure data-testid="spr-match-bands" className={`${GRAPHIC_CLASS} flex flex-col gap-[var(--spacing-xs)]`}>
      <Surface className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-[var(--spacing-sm)] p-[var(--spacing-md)]">
        <div aria-hidden="true" className="flex flex-col text-[length:var(--type-label)] font-semibold leading-[15px]">
          <span style={{ color: "var(--alliance-red)" }}>{SPR_MATCH_BANDS.red}</span>
          <span style={{ color: "var(--alliance-blue)" }}>{SPR_MATCH_BANDS.blue}</span>
        </div>
        <div role="img" aria-label={SPR_MATCH_BANDS.label} className={`${TRACK_CLASS} h-[34px]`}>
          <Band top={2} from={28} to={70} soft="var(--alliance-red-soft)" ink="var(--alliance-red)" />
          <Band top={17} from={38} to={80} soft="var(--alliance-blue-soft)" ink="var(--alliance-blue)" />
        </div>
      </Surface>
      <figcaption className="text-role-small text-[var(--color-text-muted)]">{SPR_MATCH_BANDS.caption}</figcaption>
    </figure>
  );
}

const GRAPHICS: Partial<Record<SprSectionId, () => ReactNode>> = {
  "the-strongest-robot-counts-most": () => (
    <div className={GRAPHIC_CLASS}>
      <BarChart testId="spr-weights" groups={[{ bars: SPR_WEIGHT_CHART.bars }]} max={SPR_WEIGHT_CHART.max} caption={SPR_WEIGHT_CHART.caption} />
    </div>
  ),
  "the-plus-or-minus": () => <RangeGraphic />,
  "the-bars-on-a-match-row": () => <MatchBandsGraphic />,
};

/** `/methodology/spr`, "What is SPR?". All text comes from `sprContent.ts`. */
export function SprPage() {
  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      <p className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">{SPR_LEAD}</p>
      {SPR_SECTIONS.map((section) => (
        <section key={section.id} id={section.id} className="flex flex-col gap-[var(--spacing-sm)]">
          <h2 className="text-role-heading text-[var(--color-text-primary)]">{section.heading}</h2>
          {section.paragraphs.map((paragraph, index) => (
            <p key={index} className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">
              {paragraph}
            </p>
          ))}
          {GRAPHICS[section.id]?.()}
        </section>
      ))}
    </div>
  );
}
