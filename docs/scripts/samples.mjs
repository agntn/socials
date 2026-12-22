/**
 * Builds `app/data/samples.json`, the calls the landing walks through.
 *
 * Every sample is the real tool executor run against a recorded response, so the page shows what
 * the library returns and no build reaches the network. Keep the trimmed Telegram widget even on
 * `--record`: the full page embeds transient credentials in scripts.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const recordings = new URL("test/fixtures/landing/", root);
const manifestUrl = new URL("manifest.json", recordings);
const record = process.argv.includes("--record");

/** One post per platform, each a link somebody could paste. */
export const SAMPLES = [
  { platform: "x", input: "https://x.com/jack/status/20" },
  {
    platform: "reddit",
    input: "https://www.reddit.com/r/IAmA/comments/z1c9z/i_am_barack_obama_president_of_the_united_states/",
  },
  { platform: "bitcointalk", input: "https://bitcointalk.org/index.php?topic=2228.msg29479#msg29479" },
  { platform: "stackernews", input: "https://stacker.news/items/1" },
  { platform: "hackernews", input: "https://news.ycombinator.com/item?id=8863" },
  { platform: "telegram", input: "https://t.me/telegram/83" },
  {
    platform: "discourse",
    input: "https://forum.arbitrum.foundation/t/atm-council-updates/29627/1",
  },
  { platform: "stackexchange", input: "https://bitcoin.stackexchange.com/questions/1" },
  { platform: "nostr", input: "nostr:note137kkdlrvs49xvf9xsgp6c2mz2qjn89as9kthvuytwl0yac9la44qt8trvv" },
];

const EXTENSIONS = { "application/json": "json", "application/atom+xml": "xml", "text/html": "html" };

/**
 * Replaces `fetch` with a recorder or a player.
 *
 * @param {Array<{ url: string; body: unknown; status: number; type: string; file: string }>} manifest - Recorded exchanges.
 * @returns {() => void} Restores the real `fetch`.
 */
function tape(manifest) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const key = JSON.stringify({ url, body });
    // While recording, a repeated request is answered from the tape too: Reddit allows one a while.
    const entry = manifest.find((item) => JSON.stringify({ url: item.url, body: item.body }) === key);
    if (entry) {
      return new Response(readFileSync(new URL(entry.file, recordings)), {
        status: entry.status,
        headers: { "content-type": entry.type },
      });
    }
    if (!record || new URL(url).hostname === "t.me") throw new Error(`No recording for ${url}`);
    const response = await real(input, init);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const type = (response.headers.get("content-type") ?? "").split(";")[0].trim();
    const file = `${String(manifest.length + 1).padStart(2, "0")}-${new URL(url).hostname}.${EXTENSIONS[type] ?? "txt"}`;
    writeFileSync(new URL(file, recordings), bytes);
    manifest.push({ url, body, status: response.status, type, file });
    return new Response(bytes, { status: response.status, headers: response.headers });
  };
  return () => {
    globalThis.fetch = real;
  };
}

/**
 * The same tape for Nostr relays, which speak over a `WebSocket` instead of `fetch`. An exchange is
 * one `REQ` filter and the frames that answered it, stored without the random subscription id.
 *
 * @param {Array<{ url: string; body: unknown; status: number; type: string; file: string }>} manifest - Recorded exchanges.
 * @returns {() => void} Restores the real `WebSocket`.
 */
function relayTape(manifest) {
  const Real = globalThis.WebSocket;
  /** Asks a real relay and collects its frames up to the one that ends the subscription. */
  const ask = (url, filter) =>
    new Promise((resolve, reject) => {
      const socket = new Real(url);
      const frames = [];
      const timer = setTimeout(() => socket.close(), 15_000);
      socket.onclose = () => {
        clearTimeout(timer);
        reject(new Error(`No answer from ${url}`));
      };
      socket.onopen = () => socket.send(JSON.stringify(["REQ", "record", filter]));
      socket.onmessage = ({ data }) => {
        const [type, subscription, ...rest] = JSON.parse(data);
        if (subscription !== "record") return;
        frames.push([type, ...rest]);
        if (type === "EOSE" || type === "CLOSED") {
          socket.close();
          resolve(frames);
        }
      };
    });
  globalThis.WebSocket = class {
    readyState = 0;

    constructor(url) {
      this.url = String(url);
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.({});
      });
    }

    async send(data) {
      const [command, subscription, body] = JSON.parse(data);
      if (command !== "REQ") return;
      const key = JSON.stringify({ url: this.url, body });
      let entry = manifest.find((item) => JSON.stringify({ url: item.url, body: item.body }) === key);
      if (!entry) {
        if (!record) {
          this.onerror?.({});
          return;
        }
        const frames = await ask(this.url, body).catch(() => undefined);
        if (!frames) {
          this.onerror?.({});
          return;
        }
        const file = `${String(manifest.length + 1).padStart(2, "0")}-${new URL(this.url).hostname}.json`;
        writeFileSync(new URL(file, recordings), `${JSON.stringify(frames)}\n`);
        entry = { url: this.url, body, status: 101, type: "application/json", file };
        manifest.push(entry);
      }
      for (const [type, ...rest] of JSON.parse(readFileSync(new URL(entry.file, recordings), "utf8"))) {
        this.onmessage?.({ data: JSON.stringify([type, subscription, ...rest]) });
      }
    }

    close() {
      this.readyState = 3;
    }
  };
  return () => {
    globalThis.WebSocket = Real;
  };
}

/**
 * Runs every sample through the tool executor.
 *
 * @returns {Promise<object>} The samples, with the date the responses were recorded.
 */
export async function buildSamples() {
  const saved = JSON.parse(readFileSync(manifestUrl, "utf8"));
  const manifest = record ? [] : saved.exchanges;
  const recordedAt = record ? new Date().toISOString().slice(0, 10) : saved.recordedAt;
  const restore = tape(manifest);
  const restoreRelays = relayTape(manifest);
  const environment = { ...process.env };
  try {
    const { postGet } = await import(new URL("src/tool-operations.ts", root).href);
    const { getPost, listProviders } = await import(new URL("src/index.ts", root).href);
    /** A key would miss the tape on replay and end up in the manifest on `--record`. */
    for (const { envKey } of listProviders()) if (envKey) delete process.env[envKey];
    const samples = [];
    for (const sample of SAMPLES) {
      if (record && sample.platform === "telegram") {
        manifest.push(...saved.exchanges.filter(({ file }) => file === "../telegram/post.html"));
      }
      const answer = await postGet({ post: sample.input });
      const { raw } = await getPost(sample.input, { raw: true, provider: answer.details.result.provider });
      samples.push({
        ...sample,
        post: answer.details.result,
        text: answer.content[0].text,
        /** The forum's own HTML for the one sample that has any, for the flattening panel. */
        ...(typeof raw === "string" && sample.platform === "bitcointalk" ? { html: raw } : {}),
      });
    }
    if (record) {
      mkdirSync(recordings, { recursive: true });
      writeFileSync(manifestUrl, `${JSON.stringify({ recordedAt, exchanges: manifest }, null, 2)}\n`);
    }
    return { recordedAt, samples };
  } finally {
    Object.assign(process.env, environment);
    restore();
    restoreRelays();
  }
}

if (import.meta.url === new URL(process.argv[1], "file:").href) {
  const data = await buildSamples();
  writeFileSync(new URL("docs/app/data/samples.json", root), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`${data.samples.length} samples, recorded ${data.recordedAt}`);
  for (const sample of data.samples) console.log(`  ${sample.platform} via ${sample.post.provider}: ${sample.post.author.handle}`);
}
