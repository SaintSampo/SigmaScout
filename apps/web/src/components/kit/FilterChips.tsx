import { cn } from "@/lib/utils";

export interface FilterChipOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/**
 * A row of pills where exactly one is on, for switching what a list shows.
 * Radio semantics, so arrow keys and screen readers treat it as one choice.
 * The row scrolls sideways on a phone and never wraps.
 */
export function FilterChips<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly FilterChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("touch-pan-xy flex gap-[var(--spacing-sm)] overflow-x-auto overscroll-x-contain", className)}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(option.value)}
            className={cn(
              "tap-target text-role-nav flex-none rounded-full border px-[var(--spacing-md)] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] md:min-h-9",
              on
                ? "border-[var(--ribbon-bg)] bg-[var(--ribbon-bg)] text-white"
                : "border-[var(--color-border)] bg-[var(--color-bg-surface)] font-normal text-[var(--color-text-primary)] hover:bg-[var(--color-bg-inset)]",
            )}
          >
            {option.label}
            {option.count !== undefined && <span className="tabular-nums"> {option.count.toLocaleString("en-US")}</span>}
          </button>
        );
      })}
    </div>
  );
}
