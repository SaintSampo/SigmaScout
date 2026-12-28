import { createFileRoute, Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/kit/PageHeader";
import { HowItWorksPage } from "../components/methodology/HowItWorksPage.js";
import { HOW_EXAMPLE, HOW_LEAD, HOW_PAGE_TITLE } from "../components/methodology/howItWorksContent.js";

/** The `/methodology` index: the How it works page. */
export const Route = createFileRoute("/methodology/")({
  component: MethodologyIndexPage,
});

function MethodologyIndexPage() {
  return (
    <>
      <PageHeader
        title={HOW_PAGE_TITLE}
        meta={
          <>
            {HOW_LEAD}{" "}
            {/* The example is an SPR call, so the link opens the match under SPR whatever the ribbon says. */}
            <Link to="/match/$matchKey" params={{ matchKey: HOW_EXAMPLE.matchKey }} search={{ year: HOW_EXAMPLE.season, algorithm: "spr" }} className="text-[var(--color-accent)] hover:underline">
              {HOW_EXAMPLE.matchName}
            </Link>
            .
          </>
        }
      />
      <div className="mx-auto w-full max-w-[1200px] p-[var(--spacing-md)] md:p-[var(--spacing-lg)]">
        <HowItWorksPage />
      </div>
    </>
  );
}
