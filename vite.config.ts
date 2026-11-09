import oxfmt from "@agntn/ox/oxfmt";
import oxlint from "@agntn/ox/oxlint";
import { defineConfig } from "vite-plus";

const readonlyParams = oxlint.rules?.["typescript/prefer-readonly-parameter-types"];
if (!Array.isArray(readonlyParams)) {
  throw new TypeError("@agntn/ox no longer configures typescript/prefer-readonly-parameter-types");
}
const [severity, options] = readonlyParams as [string, { allow?: unknown[] } | undefined];

export default defineConfig({
  fmt: {
    ...oxfmt,
    // changelogen writes two spaces after the warning sign of a breaking entry and oxfmt wants one.
    // Anchored, so a nested `CHANGELOG.md` is still formatted. Recorded responses stay byte for
    // byte as the source sent them.
    ignorePatterns: ["/CHANGELOG.md", "test/fixtures/*/**"],
  },
  lint: {
    ...oxlint,
    rules: {
      ...oxlint.rules,
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["typebox", "typebox/*"],
              message:
                "Take `Type` from `@agntn/tools`: OMP rewrites a bare `typebox` import to its facade, and `Value.Check` then accepts anything.",
            },
          ],
        },
      ],
      "typescript/prefer-readonly-parameter-types": [
        severity,
        {
          ...options,
          allow: [
            ...(options?.allow ?? []),
            /** Public result and option types only; an internal type gets `readonly`. */
            {
              from: "file",
              name: [
                "Account",
                "PageOptions",
                "Post",
                "PostPage",
                "Provider",
                "ProviderConfig",
                "RequestOptions",
                "RouteOptions",
                "SearchOptions",
                "Thread",
                "ThreadOptions",
              ],
            },
            /** Lib types the rule reads as mutable whatever wraps them. */
            { from: "lib", name: ["AbortSignal", "Headers", "RequestInit", "Response", "URL"] },
            { from: "package", name: "ToolDefinition", package: "@agntn/tools" },
          ],
        },
      ],
    },
    ignorePatterns: [],
  },
});
