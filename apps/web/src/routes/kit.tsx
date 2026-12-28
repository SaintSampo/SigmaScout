import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { BottomNav } from "@/components/kit/BottomNav";
import { FilterChips } from "@/components/kit/FilterChips";
import { LineTabsList, LineTabsTrigger } from "@/components/kit/LineTabs";
import { PageHeader } from "@/components/kit/PageHeader";
import { Rating } from "@/components/kit/Rating";
import { StatusChip } from "@/components/kit/StatusChip";
import { Surface } from "@/components/kit/Surface";

/** Every kit part on one page, for checking them side by side. Not linked from the navigation. */
export const Route = createFileRoute("/kit")({
  component: KitPage,
});

const FILTERS = [
  { value: "all", label: "All", count: 531 },
  { value: "locked", label: "Locked", count: 96 },
  { value: "open", label: "Open", count: 232 },
  { value: "out", label: "Out", count: 203 },
] as const;

function Part({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-[var(--spacing-sm)]">
      <h2 className="text-role-label text-[var(--color-text-muted)]">{name}</h2>
      {children}
    </section>
  );
}

function KitPage() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["value"]>("all");
  return (
    <Tabs defaultValue="matches" className="gap-0">
      <PageHeader
        title="254 The Cheesy Poofs"
        meta="65 wins, 6 losses · 92% · official events"
        aside={<Rating value={400.26} sigma={62.86} size="hero" />}
        tabs={
          <LineTabsList className="border-b-0">
            <LineTabsTrigger value="matches">Matches</LineTabsTrigger>
            <LineTabsTrigger value="history">Rating history</LineTabsTrigger>
          </LineTabsList>
        }
      />
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-[var(--spacing-xl)] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        <TabsContent value="matches" className="flex flex-col gap-[var(--spacing-xl)]">
          <Part name="Rating">
            <Surface className="flex flex-wrap items-baseline gap-[var(--spacing-xl)] p-[var(--spacing-md)]">
              <Rating value={400.26} sigma={62.86} size="hero" />
              <Rating value={253.23} sigma={50.25} />
              <Rating value={33.14} />
            </Surface>
          </Part>
          <Part name="Status chip">
            <Surface className="flex flex-wrap items-center gap-[var(--spacing-sm)] p-[var(--spacing-md)]">
              <StatusChip tone="positive" proven>
                Locked
              </StatusChip>
              <StatusChip tone="positive">Won</StatusChip>
              <StatusChip tone="negative">Lost</StatusChip>
              <StatusChip tone="neutral">Tie</StatusChip>
              <StatusChip tone="neutral">Out</StatusChip>
            </Surface>
          </Part>
          <Part name="Filter chips">
            <FilterChips label="Show teams" options={FILTERS} value={filter} onChange={setFilter} />
          </Part>
          <Part name="Surface">
            <Surface className="p-[var(--spacing-md)]">
              <p className="text-role-body">One white panel with a hairline edge. Every card and table on the site sits in one.</p>
            </Surface>
          </Part>
        </TabsContent>
        <TabsContent value="history">
          <Surface className="p-[var(--spacing-md)]">
            <p className="text-role-body">The second tab, to show the underline moving.</p>
          </Surface>
        </TabsContent>
        <Part name="Bottom navigation (phones only)">
          <BottomNav />
        </Part>
      </div>
    </Tabs>
  );
}
