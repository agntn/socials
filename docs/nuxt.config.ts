import { resolve } from "node:path";
import { socialsTheme } from "./shiki-theme";

/** Bundled from the checkout's sources: no dist/ needed, bare imports resolve from the root. */
const librarySource = resolve(import.meta.dirname, "../src");

/** Packages the aliased sources import; each also goes in `optimizeDeps`. */
const LIBRARY_DEPENDENCIES = ["@agntn/encodings"];

export default defineNuxtConfig({
  extends: ["docus"],
  alias: {
    /** The landing flattens one post in the browser with the function the providers use. */
    "#socials/text": resolve(librarySource, "core/text.ts"),
    "@agntn/socials": resolve(librarySource, "index.ts"),
  },
  vite: {
    build: { target: "es2024" },
    /** `../src` resolves bare imports from the repo root upward, never from docs/node_modules, unless deduped. */
    resolve: { dedupe: LIBRARY_DEPENDENCIES },
    optimizeDeps: {
      include: ["@agntn/encodings/html"],
    },
  },
  devtools: { enabled: false },
  telemetry: false,
  site: {
    url: "https://socials.agntn.dev",
    name: "@agntn/socials",
  },
  /** Docus lists `content/` only and leaves app routes out, so the Vue pages come from here. */
  sitemap: {
    sources: ["/api/__sitemap__/pages"],
  },
  /** Spelled out, or agent discovery lumps the guide and the providers into one `Docs` list. */
  llms: {
    title: "@agntn/socials",
    description:
      "Read posts from X, Reddit, Bitcointalk, Discourse, Stack Exchange, Stacker News, Hacker News, Telegram and Nostr. One shape and no API key.",
    sections: [
      {
        title: "MCP",
        description: "The pages of this site over Streamable HTTP, for an agent that reads docs.",
        links: [
          {
            title: "MCP endpoint",
            href: "https://socials.agntn.dev/mcp",
            description:
              "Add it to any MCP client as an HTTP server, for example `claude mcp add --transport http socials-docs https://socials.agntn.dev/mcp`. It serves these pages. The posts come from the package's own server, `npx -y @agntn/socials mcp`.",
          },
        ],
      },
      {
        title: "Guide",
        contentCollection: "docs",
        contentFilters: [{ field: "path", operator: "LIKE", value: "/guide%" }],
      },
      {
        title: "Providers",
        contentCollection: "docs",
        contentFilters: [{ field: "path", operator: "LIKE", value: "/providers%" }],
      },
    ],
  },
  /** Docus pages define their own OG images; the alt text is the one thing they leave unset. */
  ogImage: {
    defaults: {
      alt: "@agntn/socials: posts from nine platforms without an API key",
    },
  },
  icon: {
    clientBundle: {
      icons: [
        "lucide:arrow-down",
        "lucide:arrow-left",
        "lucide:arrow-right",
        "lucide:arrow-up",
        "lucide:arrow-up-right",
        "lucide:book-open",
        "lucide:bot",
        "lucide:check",
        "lucide:chevron-down",
        "lucide:chevron-left",
        "lucide:chevron-right",
        "lucide:chevrons-up-down",
        "lucide:circle-alert",
        "lucide:circle-check",
        "lucide:circle-x",
        "lucide:copy",
        "lucide:external-link",
        "lucide:info",
        "lucide:library",
        "lucide:link",
        "lucide:list-ordered",
        "lucide:messages-square",
        "lucide:route",
        "lucide:square-terminal",
        "lucide:table",
        "lucide:triangle-alert",
        "lucide:x",
        "lucide:zap",
        "lucide:antenna",
        "simple-icons:bitcoin",
        "simple-icons:discourse",
        "simple-icons:github",
        "simple-icons:npm",
        "simple-icons:reddit",
        "simple-icons:stackexchange",
        "simple-icons:telegram",
        "simple-icons:x",
        "simple-icons:ycombinator",
        "vscode-icons:file-type-js",
        "vscode-icons:file-type-json",
        "vscode-icons:file-type-shell",
        "vscode-icons:file-type-typescript",
      ],
    },
  },
  colorMode: {
    preference: "dark",
  },
  app: {
    head: {
      /** favicon.svg is the source; the PNGs and favicon.ico are cut from it with ImageMagick. */
      link: [
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
        { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
        { rel: "manifest", href: "/site.webmanifest" },
      ],
      meta: [
        { name: "theme-color", media: "(prefers-color-scheme: dark)", content: "#0b0d10" },
        { name: "theme-color", media: "(prefers-color-scheme: light)", content: "#eef1f4" },
        { name: "apple-mobile-web-app-title", content: "socials" },
        { name: "author", content: "oritwoen" },
        { property: "og:locale", content: "en_US" },
      ],
    },
  },
  nitro: {
    preset: "cloudflare_module",
    /**
     * One MCP SDK in the worker. The Docus toolkit builds its server from one copy and `agents` checks it
     * with `instanceof` against another. pnpm can split them by the peers each copy resolves.
     */
    alias: {
      "@modelcontextprotocol/sdk": resolve(import.meta.dirname, "node_modules/@modelcontextprotocol/sdk/dist/esm"),
    },
    compatibilityDate: "2026-09-03",
    esbuild: { options: { target: "es2024" } },
    cloudflare: {
      deployConfig: true,
      nodeCompat: true,
    },
  },
  /** Nuxt's own prerender option. The same keys under `nitro.prerender` are deprecated. */
  prerender: {
    crawlLinks: true,
    routes: ["/", "/sitemap.xml", "/robots.txt", "/llms.txt", "/llms-full.txt"],
  },
  compatibilityDate: "2026-09-03",
  /** Fonts live in public/fonts and app/assets/fonts.css, where nuxt-og-image reads them from. */
  css: ["~/assets/fonts.css"],
  fonts: {
    families: [
      { name: "Figtree", provider: "local", weights: [400, 500] },
      { name: "Fira Code", provider: "local", weights: [400, 500] },
    ],
  },
  content: {
    database: {
      type: "d1",
      bindingName: "DB",
    },
    build: {
      markdown: {
        highlight: {
          theme: {
            default: socialsTheme,
            light: socialsTheme,
            dark: socialsTheme,
          },
        },
      },
    },
  },
});
