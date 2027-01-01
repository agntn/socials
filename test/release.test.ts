import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { indexTools, invokeTool, resultText } from "@agntn/tools";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import type { socialsTools } from "../src/tools.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const read = (path: string) => readFileSync(join(root, path), "utf8");

const workflow = read(".github/workflows/release.yml");

/* One job of `release.yml`, up to the next header. */
const job = (name: string) =>
  workflow.match(new RegExp(String.raw`^  ${name}:\n(?:(?:    .*)?\n)+`, "mu"))?.[0] ?? "";

const steps = (name: string) =>
  [...job(name).matchAll(/^\s*run: (.+)$/gmu)].map((match) => match[1] ?? "");

const needs = (name: string) => /^ {4}needs: (.+)$/mu.exec(job(name))?.[1];

describe("a release", () => {
  /** The `socials mcp` tests start the built bin. */
  it("builds before the tests on the tag", () => {
    expect(steps("test")).toContain("pnpm build");
    expect(steps("test").indexOf("pnpm build")).toBeLessThan(steps("test").indexOf("pnpm test"));
  });

  /** uppt runs no tests, so npm waits for the tag's suite. */
  it("packs only after the tests and publishes only after the pack", () => {
    expect(needs("pack")).toBe("test");
    expect(needs("publish")).toBe("pack");
  });

  /** The repo is private, and the tag's checkout in pack can't read it otherwise. */
  it("lets the pack job read the repository", () => {
    expect(job("pack")).toMatch(/^ {4}permissions:\n {6}contents: read$/mu);
  });

  /** `uppt/pack` builds nothing, so `dist/` comes from prepack. */
  it("builds dist through prepack", () => {
    const manifest = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

    expect(manifest.scripts.prepack).toMatch(/build/u);
  });

  it.skipIf(!existsSync(join(root, "dist")))("exposes only the native tool array", async () => {
    // A static import would fail before the test can skip a checkout without dist.
    const entry = await import("@agntn/socials/tools");
    expect(Object.keys(entry)).toEqual(["socialsTools"]);
    expectTypeOf<(typeof entry.socialsTools)[number]["name"]>().toEqualTypeOf<
      (typeof socialsTools)[number]["name"]
    >();

    const providers = indexTools(entry.socialsTools).get("socials_providers");
    if (!providers) throw new Error("Missing socials_providers");
    const result = await invokeTool(providers, { platform: "telegram" });
    expect(resultText(result)).toMatch(/^telegram /mu);
  });

  /** obuild's remove-comments leaves every map pointing at the wrong line, worse than no map. */
  it.skipIf(!existsSync(join(root, "dist")))("ships no source maps", () => {
    const pointers = globSync("dist/**/*.{mjs,d.mts}", { cwd: root }).filter((file) =>
      read(file).includes("sourceMappingURL"),
    );

    expect([...globSync("dist/**/*.map", { cwd: root }), ...pointers]).toEqual([]);
  });
});
