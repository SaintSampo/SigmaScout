import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/** Every `.text-role-*` class in `theme.css`. */
const TEXT_ROLES = ["micro", "caption", "label", "small", "body", "lead", "nav", "ribbon-nav", "heading", "title", "display", "hero", "spread-suffix"]

// Without its own group a role class reads as a text colour, and a real colour
// class beside it would drop it.
const twMerge = extendTailwindMerge<"text-role">({
  extend: { classGroups: { "text-role": [{ "text-role": TEXT_ROLES }] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
