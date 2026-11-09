# @agntn/socials docs

The rules every `*.agntn.dev` site shares live in the agntn design system. This file records only what this site owns and where it departs.

## Instruments

| File | Where it sits | Object |
| --- | --- | --- |
| `LandingPost.vue` | under the hero zone | one recorded post per platform, as the library returns it |
| `LandingRefs.vue` | feature "A link is the whole question" | the reference a link parses into |
| `LandingFallback.vue` | feature "One door shut? Try the next" | the queue of sources per operation |
| `LandingFlatten.vue` | feature "Text a model can read" | one forum post, markup and text |
| `LandingProviders.vue` | registry section of the landing | every provider as a cell, one band per platform |
| `LandingStart.vue` | closing section of the landing | install line and the first read |
| `ProviderRoster.vue` | `/providers` and each platform page | the registry as a roster |

## Anatomy

- **LandingPost** is a rotating dossier. Bar with the call and the recording date, subject band with the platform's glyph in the reticle, the author and one line of the post, the post text in a five line pane under the identity, a five row readout (provider in the accent, id, date, replies, likes) with one gauge tick per platform, the full tool response in the dialog, previous and next in the footer.
- **LandingRefs, LandingFallback, LandingFlatten** are small instruments beside text. The first two follow the same clock as LandingPost, so all three show the same platform. Their values are computed in the tab by the library: `parsePostRef`, `candidates`, `htmlToText`.
- **LandingProviders** shows the registry as cells (glyph, key, host, node) in one band per platform. The node of the first source in a queue is filled.
- **ProviderRoster** has four columns: provider with its place in the queue, platform, endpoint host, and how many of the operations it serves, reached by a leader. The operations themselves are in the tooltip.

## Data

- The posts on the landing come from `app/data/samples.json`, built by `scripts/samples.mjs` from responses recorded under `test/fixtures/landing/`. The root test `test/docs.test.ts` rebuilds the file and compares, so a change to a mapper or a formatter has to regenerate it.
- Counts (platforms, sources, keys needed) are read from the registry. No page types one in.

## Differences

- **No playground.** Reading a post means a request to a third party, and a page that makes those for anyone is an open proxy. The landing replays recordings instead and says so in its bar and in the footer.
- **No `/mcp` for the tools.** The Docus endpoint serves the pages of this site only, for the same reason.
- **Three metrics, one of them a zero.** The hero's accent value is the number of API keys needed. A zero in the accent is the point of the library.
- **Brand glyphs in the reticle.** X, Reddit, Bitcoin and Y Combinator come from the monochrome `simple-icons` set, since the subjects are platforms. Stacker News has no glyph there and gets the bolt.
