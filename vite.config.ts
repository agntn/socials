import oxfmt from "@agntn/ox/oxfmt";
import oxlint from "@agntn/ox/oxlint";
import { defineConfig } from "vite-plus";

const [severity, options] = oxlint.rules["typescript/prefer-readonly-parameter-types"];

export default defineConfig({
  fmt: {
    ...oxfmt,
    // Recorded responses stay byte for byte as the source sent them. The site in docs/ is
    // formatted by its own rules.
    ignorePatterns: ["test/fixtures/*/**", "docs"],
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
            ...options.allow,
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
            { from: "lib", name: "RequestInit" },
          ],
        },
      ],
    },
    /** The site has its own toolchain: Nuxt and Vue files this config knows nothing about. */
    ignorePatterns: ["docs"],
  },
});
