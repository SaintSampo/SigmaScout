import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { Surface } from "@/components/kit/Surface";
import { preserveSearch } from "@/lib/preserveSearch";
import { METHODOLOGY_CARDS, METHODOLOGY_GROUPS, type MethodologyCardDescriptor } from "./methodologyCardData.js";

function CardList({ cards }: { cards: readonly MethodologyCardDescriptor[] }) {
  return (
    <Surface className="flex flex-col overflow-hidden">
      {cards.map((card) => (
        <Link
          key={card.to}
          to={card.to}
          search={preserveSearch}
          data-testid={card.testId}
          className="flex items-center gap-[var(--spacing-md)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] first:border-t-0 hover:bg-[var(--color-bg-inset)]"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold text-[var(--color-text-primary)]">{card.title}</span>
            <span className="text-role-small text-[var(--color-text-muted)]">{card.blurb}</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-[var(--color-text-muted)]" />
        </Link>
      ))}
    </Surface>
  );
}

/** The deeper pages in three groups by reader, then the ungrouped links as one quiet line. */
export function MethodologyCards() {
  return (
    <div data-testid="methodology-cards" className="flex flex-col gap-[var(--spacing-lg)]">
      {METHODOLOGY_GROUPS.map((group) => (
        <section key={group.id} data-testid={`methodology-group-${group.id}`} className="flex flex-col gap-[var(--spacing-sm)]">
          <div>
            <h3 className="text-role-body font-semibold">{group.heading}</h3>
            <p className="text-role-small text-[var(--color-text-muted)]">{group.blurb}</p>
          </div>
          <CardList cards={METHODOLOGY_CARDS.filter((card) => card.group === group.id)} />
        </section>
      ))}
      {METHODOLOGY_CARDS.filter((card) => card.group === undefined).map((card) => (
        <Link key={card.to} to={card.to} search={preserveSearch} data-testid={card.testId} className="tap-target inline-flex items-center self-start text-role-small text-[var(--color-accent)] hover:underline">
          {card.title}
        </Link>
      ))}
    </div>
  );
}
