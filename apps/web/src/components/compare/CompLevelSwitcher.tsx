import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CompareCompLevelView } from "../../lib/api/compare.js";

/**
 * The Compare page's match type switcher. A button group, not Radix `Tabs`: it
 * filters two sections that stay mounted, and `TabsList`'s fixed 32px height
 * fights the 44px tap target. Fully controlled, so `compare.tsx` holds the one
 * copy of the state.
 */

export const COMP_LEVEL_SWITCHER_TESTID = "compare-comp-level-switcher";

const COMP_LEVEL_SWITCHER_GROUP_LABEL = "Match type";

export interface CompLevelViewOption {
  readonly view: CompareCompLevelView;
  readonly label: string;
}

/** In fixed display order. */
export const COMP_LEVEL_VIEW_OPTIONS: readonly CompLevelViewOption[] = [
  { view: "combined", label: "Combined" },
  { view: "qualification", label: "Qualification" },
  { view: "elimination", label: "Elimination" },
];

export const DEFAULT_COMP_LEVEL_VIEW: CompareCompLevelView = "combined";

export function compLevelSegmentTestId(view: CompareCompLevelView): string {
  return `${COMP_LEVEL_SWITCHER_TESTID}-segment-${view}`;
}

export interface CompLevelSwitcherProps {
  readonly value: CompareCompLevelView;
  readonly onValueChange: (view: CompareCompLevelView) => void;
}

export function CompLevelSwitcher({ value, onValueChange }: CompLevelSwitcherProps) {
  return (
    <div
      role="group"
      aria-label={COMP_LEVEL_SWITCHER_GROUP_LABEL}
      data-testid={COMP_LEVEL_SWITCHER_TESTID}
      className="inline-flex gap-[var(--spacing-xs)]"
    >
      {COMP_LEVEL_VIEW_OPTIONS.map((option) => {
        const isActive = option.view === value;
        return (
          <Button
            key={option.view}
            type="button"
            variant={isActive ? "default" : "ghost"}
            aria-pressed={isActive}
            data-testid={compLevelSegmentTestId(option.view)}
            className={cn("tap-target")}
            onClick={() => onValueChange(option.view)}
          >
            {option.label}
          </Button>
        );
      })}
    </div>
  );
}
