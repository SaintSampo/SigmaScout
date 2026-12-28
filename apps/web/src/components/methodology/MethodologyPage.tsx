import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/kit/PageHeader";
import { preserveSearch } from "@/lib/preserveSearch";

/** The frame every page under How it works shares: the title band with a way back, then the page's own body. */
export function MethodologyPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <PageHeader
        title={title}
        meta={
          <Link to="/methodology" search={preserveSearch} className="text-[var(--color-accent)] hover:underline">
            Back to How it works
          </Link>
        }
      />
      <div className="mx-auto w-full max-w-[1200px] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">{children}</div>
    </>
  );
}
