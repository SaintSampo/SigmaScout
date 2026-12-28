import type { ComponentProps } from "react";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/** The one tab strip: text tabs, the open one marked by a green underline. Wraps on a narrow screen. */
export function LineTabsList({ className, ...props }: ComponentProps<typeof TabsList>) {
  return <TabsList variant="line" className={cn("w-full flex-wrap justify-start gap-x-[var(--spacing-lg)] border-b border-[var(--color-border)] p-0", className)} {...props} />;
}

/*
 * The `!` overrides beat the primitive's underline geometry, whose selectors
 * carry an ancestor attribute and so outrank a plain utility.
 */
export function LineTabsTrigger({ className, ...props }: ComponentProps<typeof TabsTrigger>) {
  return (
    <TabsTrigger
      className={cn(
        "tap-target text-role-nav px-0 after:bottom-0! after:h-[3px]! after:rounded-t-sm data-[state=active]:after:bg-[var(--color-accent)]",
        className,
      )}
      {...props}
    />
  );
}
