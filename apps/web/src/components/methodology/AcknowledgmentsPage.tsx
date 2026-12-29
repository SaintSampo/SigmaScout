import { Link } from "@tanstack/react-router";
import {
  ACKNOWLEDGMENTS_ACCURACY_LINK_ENTRY_ID,
  ACKNOWLEDGMENTS_BUILT_WITH_HOSTING,
  ACKNOWLEDGMENTS_BUILT_WITH_TITLE,
  ACKNOWLEDGMENTS_ENTRIES,
  ACKNOWLEDGMENTS_LEAD,
  ACKNOWLEDGMENTS_PACKAGES,
} from "./acknowledgmentsContent.js";

/** Cross route search carry, as in `Ribbon.tsx`. */
function preserveSearch(prev: Record<string, unknown>): never {
  return prev as never;
}

/**
 * The Acknowledgments page body. Each link sits inside its `h2`, so the heading
 * and the link share one accessible name. The accuracy link is a typed `Link`,
 * so it is here and not in the content strings.
 */
export function AcknowledgmentsPage() {
  return (
    <div className="flex flex-col gap-[var(--spacing-lg)]">
      <p className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">{ACKNOWLEDGMENTS_LEAD}</p>
      {ACKNOWLEDGMENTS_ENTRIES.map((entry) => (
        <section key={entry.id} className="flex flex-col gap-[var(--spacing-xs)]">
          <h2 className="text-role-heading text-[var(--color-text-primary)]">
            <a
              href={entry.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--color-accent)] underline underline-offset-2"
            >
              {entry.name}
            </a>
          </h2>
          {entry.paragraphs.map((paragraph, index) => (
            <p key={index} className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">
              {paragraph}
            </p>
          ))}
          {entry.id === ACKNOWLEDGMENTS_ACCURACY_LINK_ENTRY_ID && (
            <Link
              to="/methodology/compare"
              search={preserveSearch}
              className="text-role-body font-semibold text-[var(--color-accent)] underline underline-offset-2"
            >
              See the algorithm accuracy comparison
            </Link>
          )}
        </section>
      ))}
      <section className="flex flex-col gap-[var(--spacing-xs)]">
        <h2 className="text-role-heading text-[var(--color-text-primary)]">{ACKNOWLEDGMENTS_BUILT_WITH_TITLE}</h2>
        <p className="max-w-[72ch] text-role-body text-[var(--color-text-primary)]">
          {ACKNOWLEDGMENTS_PACKAGES.map((entry) => entry.label).join(", ")}. {ACKNOWLEDGMENTS_BUILT_WITH_HOSTING}
        </p>
      </section>
    </div>
  );
}
