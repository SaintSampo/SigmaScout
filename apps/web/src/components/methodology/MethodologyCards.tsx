import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { Surface } from "@/components/kit/Surface";
import { preserveSearch } from "@/lib/preserveSearch";
import { METHODOLOGY_CARDS } from "./methodologyCardData.js";

/** The deeper pages as one list: a title and one line each, in the order `METHODOLOGY_CARDS` gives. */
export function MethodologyCards() {
  return (
    <Surface data-testid="methodology-cards" className="flex flex-col overflow-hidden">
      {METHODOLOGY_CARDS.map((card) => (
        <Link
          key={card.to}
          to={card.to}
          search={preserveSearch}
          data-testid={card.testId}
          className="flex items-center gap-[var(--spacing-md)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] first:border-t-0 hover:bg-[var(--color-bg-inset)]"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold text-[var(--color-text-primary)]">{card.title}</span>
            <span className="text-[13px] text-[var(--color-text-muted)]">{card.blurb}</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-[var(--color-text-muted)]" />
        </Link>
      ))}
    </Surface>
  );
}
