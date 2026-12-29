import type { ReactNode } from "react";
import { Surface } from "@/components/kit/Surface";

/**
 * Small graphics the How it works pages share. Every label and value is real
 * text, so a screen reader gets the numbers and the bars are decoration.
 */

export interface Bar {
  readonly label: string;
  /** On the same scale as `max`. */
  readonly value: number;
  /** The number as printed beside the bar. */
  readonly display: string;
  /** The row the reader should look at first. At most one per group. */
  readonly lead?: boolean;
}

export interface BarGroup {
  /** Omit for a single ungrouped list. */
  readonly heading?: string;
  readonly bars: readonly Bar[];
}

/**
 * Labelled horizontal bars on one shared scale. Bars start at zero, since a
 * bar's length is the number.
 */
export function BarChart({ groups, max, caption, testId }: { groups: readonly BarGroup[]; max: number; caption?: string; testId?: string }) {
  return (
    <figure data-testid={testId} className="flex min-w-0 flex-col gap-[var(--spacing-xs)]">
      <Surface className="flex flex-col gap-[var(--spacing-md)] p-[var(--spacing-md)]">
        {groups.map((group, index) => (
          <div key={group.heading ?? index} className="flex flex-col gap-[var(--spacing-xs)]">
            {group.heading !== undefined && <div className="text-[13px] font-semibold">{group.heading}</div>}
            <div className="grid grid-cols-[minmax(88px,38%)_minmax(0,1fr)_auto] items-center gap-x-[var(--spacing-sm)] gap-y-[6px]">
              {group.bars.map((bar) => (
                <div key={bar.label} className={`contents ${bar.lead === true ? "font-semibold" : ""}`}>
                  <span className="text-[14px] leading-tight">{bar.label}</span>
                  <span aria-hidden="true" className="h-3 rounded-full bg-[var(--color-bg-inset)]">
                    <span
                      className="block h-3 rounded-full"
                      style={{ width: `${Math.max(0, Math.min(100, (bar.value / max) * 100))}%`, minWidth: bar.value > 0 ? 3 : 0, background: bar.lead === true ? "var(--color-accent)" : "var(--loser-ink)" }}
                    />
                  </span>
                  <span className="text-right text-[14px] tabular-nums">{bar.display}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Surface>
      {caption !== undefined && <figcaption className="text-[13px] text-[var(--color-text-muted)]">{caption}</figcaption>}
    </figure>
  );
}

export interface FlowStep {
  readonly title: string;
  readonly body: string;
}

/** Numbered steps in a row on a wide screen and a column on a phone. */
export function Flow({ steps, testId }: { steps: readonly FlowStep[]; testId?: string }) {
  return (
    <ol data-testid={testId} className="grid grid-cols-1 gap-[var(--spacing-sm)] md:grid-flow-col md:auto-cols-fr">
      {steps.map((step, index) => (
        <li key={step.title}>
          <Surface className="flex h-full flex-col gap-[var(--spacing-xs)] p-[var(--spacing-md)]">
            <div className="flex items-center gap-[var(--spacing-xs)]">
              <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-inset)] text-[13px] font-semibold">
                {index + 1}
              </span>
              <span className="font-semibold">{step.title}</span>
            </div>
            <span className="text-[14px] text-[var(--color-text-muted)]">{step.body}</span>
          </Surface>
        </li>
      ))}
    </ol>
  );
}

/** A titled card for one fact with its own small graphic. */
export function FactCard({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <Surface className="flex flex-col gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
      <div className="font-semibold">{title}</div>
      {children}
      {note !== undefined && <div className="text-[13px] text-[var(--color-text-muted)]">{note}</div>}
    </Surface>
  );
}
