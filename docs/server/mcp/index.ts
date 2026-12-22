import { version } from "../../../package.json";

/** The Docus page tools as `socials`, with a pitch and an icon so the card is more than a name. */
export default defineMcpHandler({
  name: "socials",
  version,
  description:
    "The docs for @agntn/socials, which reads posts from X, Reddit, Bitcointalk, Discourse, Stack Exchange, Stacker News, Hacker News, Telegram and Nostr without an API key. List the pages or read one. To read the posts themselves, run the package's own server: npx -y @agntn/socials mcp.",
  /** Absolute URLs, so the card loses its icon without a word once either file leaves public/. */
  icons: [
    { src: "https://socials.agntn.dev/favicon.svg", mimeType: "image/svg+xml", sizes: ["any"] },
    { src: "https://socials.agntn.dev/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
  ],
});
