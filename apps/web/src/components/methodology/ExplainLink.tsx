import { Link, useRouter } from "@tanstack/react-router";
import { preserveSearch } from "@/lib/preserveSearch";
import type { ReadingCardId } from "./readingContent.js";

/**
 * A quiet link from a key or caption to the card that explains it on
 * `/methodology/reading`. The tap area reaches 44px through padding that a
 * matching negative margin takes back, so the line it sits in keeps its height.
 */
export function ExplainLink({ card, children = "How to read this", className }: { card: ReadingCardId; children?: string; className?: string }) {
  // A key drawn outside a router (a unit test) still gets a working link.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null | undefined;
  const shared = {
    "data-testid": `explain-link-${card}`,
    className: `-my-[15px] inline-block py-[15px] font-normal whitespace-nowrap text-[var(--color-accent)] underline underline-offset-2 ${className ?? ""}`,
  };
  if (router == null) {
    return (
      <a href={`/methodology/reading#${card}`} {...shared}>
        {children}
      </a>
    );
  }
  return (
    <Link to="/methodology/reading" hash={card} search={preserveSearch} {...shared}>
      {children}
    </Link>
  );
}
