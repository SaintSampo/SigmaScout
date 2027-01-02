import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn and the text role classes", () => {
  it("keeps a role class beside a text colour class, in either order", () => {
    expect(cn("text-role-body", "text-[var(--color-text-muted)]")).toBe("text-role-body text-[var(--color-text-muted)]");
    expect(cn("text-[var(--color-text-muted)]", "text-role-small")).toBe("text-[var(--color-text-muted)] text-role-small");
    expect(cn("text-role-label", "text-white")).toBe("text-role-label text-white");
  });

  it("resolves two role classes to the last one", () => {
    expect(cn("text-role-body", "text-role-label")).toBe("text-role-label");
    expect(cn("text-role-hero text-[var(--color-accent)]", "text-role-small")).toBe("text-[var(--color-accent)] text-role-small");
  });

  it("knows every role class the stylesheet defines", () => {
    const css = readFileSync(join(__dirname, "../styles/theme.css"), "utf8");
    const roles = new Set(Array.from(css.matchAll(/\.(text-role-[a-z-]+)/g), (m) => m[1]!));
    expect(roles.size).toBeGreaterThan(5);
    for (const role of roles) expect(cn(role, "text-[var(--color-text-muted)]")).toBe(`${role} text-[var(--color-text-muted)]`);
    for (const role of roles) expect(cn("text-role-body", role)).toBe(role);
  });
});
