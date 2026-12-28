import type { ReactNode } from "react";

/**
 * The top of every page: a white band holding the title, one line of
 * context, an optional picture beside them, optional controls, and the
 * page's tabs sitting on its bottom edge.
 *
 * A plain `div`, not a `header`: the ribbon is the page's one banner
 * landmark, and a second one would confuse a screen reader's landmark list.
 */
export function PageHeader({ title, meta, lead, aside, tabs }: { title: ReactNode; meta?: ReactNode; lead?: ReactNode; aside?: ReactNode; tabs?: ReactNode }) {
  return (
    <div data-testid="page-header" className="border-b border-[var(--color-border)] bg-[var(--color-bg-surface)]">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-[var(--spacing-md)] px-[var(--spacing-md)] pt-[var(--spacing-lg)] md:px-[var(--spacing-lg)]">
        {/* One line from `lg` up: the controls keep their width and the title side gives way. */}
        <div className="flex flex-wrap items-end justify-between gap-x-[var(--spacing-xl)] gap-y-[var(--spacing-md)] lg:flex-nowrap">
          <div className="flex min-w-0 items-start gap-[var(--spacing-md)] md:items-center">
            {lead}
            <div className="flex min-w-0 flex-col gap-[var(--spacing-xs)]">
              <h1 className="text-role-title text-balance">{title}</h1>
              {meta !== undefined && <div className="text-role-body text-[var(--color-text-muted)]">{meta}</div>}
            </div>
          </div>
          {aside !== undefined && aside !== false && <div className="flex w-full flex-wrap items-end gap-[var(--spacing-md)] md:w-auto lg:shrink-0 lg:flex-nowrap">{aside}</div>}
        </div>
        {/* With no tabs the band still needs air under the title. */}
        {tabs !== undefined && tabs !== false ? tabs : <div aria-hidden="true" />}
      </div>
    </div>
  );
}
