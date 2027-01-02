import { Link } from "@tanstack/react-router";
import { Surface } from "@/components/kit/Surface";
import { preserveSearch } from "@/lib/preserveSearch";
import { EPA_CONTENT, OPR_CONTENT, type RatingFactsContent } from "./ratingFactsContent.js";

/** A short rating page: the lead, the facts as a two column table, then the ways on. */
function RatingFactsPage({ content, testId }: { content: RatingFactsContent; testId: string }) {
  return (
    <div className="flex max-w-[720px] flex-col gap-[var(--spacing-lg)]">
      <p className="text-role-body">{content.lead}</p>
      <Surface data-testid={testId}>
        <dl className="grid grid-cols-1 md:grid-cols-[180px_minmax(0,1fr)]">
          {content.facts.map((row) => (
            <div key={row.label} className="grid grid-cols-subgrid gap-x-[var(--spacing-md)] border-t border-[var(--color-border)] px-[var(--spacing-md)] py-[var(--spacing-sm)] first:border-t-0 md:col-span-2">
              <dt className="font-semibold">{row.label}</dt>
              <dd className="text-role-body">{row.fact}</dd>
            </div>
          ))}
        </dl>
      </Surface>
      <p className="text-role-body">{content.role}</p>
      <div className="flex flex-wrap gap-x-[var(--spacing-lg)]">
        {content.links.map((link) => (
          <Link key={link.to} to={link.to} search={preserveSearch} className="tap-target inline-flex items-center font-semibold text-[var(--color-accent)] hover:underline">
            {link.label}
          </Link>
        ))}
      </div>
    </div>
  );
}

/** `/methodology/opr`. All text comes from `ratingFactsContent.ts`. */
export function OprPage() {
  return <RatingFactsPage content={OPR_CONTENT} testId="opr-facts" />;
}

/** `/methodology/epa`. All text comes from `ratingFactsContent.ts`. */
export function EpaPage() {
  return <RatingFactsPage content={EPA_CONTENT} testId="epa-facts" />;
}
