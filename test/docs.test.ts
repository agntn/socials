import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";

/** The generator is plain JavaScript the docs build also runs, so it has no types to import. */
const generator = (await import(new URL("../docs/scripts/samples.mjs", import.meta.url).href)) as {
  buildSamples: () => Promise<unknown>;
};

const committed = JSON.parse(
  readFileSync(new URL("../docs/app/data/samples.json", import.meta.url), "utf8"),
) as { samples: Array<{ platform: string; post: { provider: string; title?: string } }> };

describe("the landing samples", () => {
  /** A change to a mapper or a formatter has to regenerate the file: `node docs/scripts/samples.mjs`. */
  it("are what the library returns for the recorded responses", async () => {
    expect(await generator.buildSamples()).toEqual(committed);
  });

  it("cover every platform through its first provider", () => {
    expect(committed.samples.map((sample) => [sample.platform, sample.post.provider])).toEqual([
      ["x", "fxtwitter"],
      ["reddit", "redditrss"],
      ["bitcointalk", "bitcointalk"],
      ["stackernews", "stackernews"],
      ["hackernews", "hackernews"],
      ["telegram", "telegram"],
      ["discourse", "discourse"],
      ["stackexchange", "stackexchange"],
      ["nostr", "nostr"],
    ]);
  });

  /** The forum marks a message opened by its own link with an arrow before the subject. */
  it("read the subject of a Bitcointalk message opened by its own link", () => {
    expect(committed.samples[2]?.post.title).toBe(
      "Added some DoS limits, removed safe mode (0.3.19)",
    );
  });
});
