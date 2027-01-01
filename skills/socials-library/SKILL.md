---
name: socials-library
description: Integrate @agntn/socials into JavaScript or TypeScript. Parse links, choose a provider, keep pagination on one source and handle failed or empty reads in application code.
license: MIT
compatibility: Install @agntn/socials in a project using a Node.js version supported by its engines field. Parsing and listing providers work offline.
---

# Which source answered?

Use the library when writing an application. For a one-off lookup, the Socials tools already return the source alongside the post.

## Start with the link

Use `parsePostRef`, `parseThreadRef` or `parseAccountRef` for the operation you intend. Keep the whole reference. Question 42 on Stack Overflow and question 42 on another site have very little in common.

Run this offline in a project with `@agntn/socials` installed. Compare the candidates for one Hacker News item with those for its discussion.

```sh
node --input-type=module <<'JS'
import { candidates, parsePostRef, parseThreadRef } from '@agntn/socials';

const url = 'https://news.ycombinator.com/item?id=8863';
const post = parsePostRef(url);
const thread = parseThreadRef(url);
console.log(post, candidates({ platform: post.platform, capability: 'post' }));
console.log(thread, candidates({ platform: thread.platform, capability: 'thread' }));
console.log(parseThreadRef('https://stackoverflow.com/q/11227809'));
JS
```

## Pick the routing policy

Use `getPost`, `getThread`, `getAccount` or `getAccountPosts` with the URL or parsed reference. For text search, call `searchPosts(text, { platform })`. `candidates` checks the operation, not every filter or the source's availability.

Why didn't the next source get a turn? By default, the first successful result wins. An empty page is a result. To compare sources, call each explicitly with `provider`. Use `listProviders()` to see sources that require an explicit choice.

On the next page, set `cursor` to `nextCursor` and `provider` to the issuer. Check `page.provider`, then `page.posts[0]?.provider`. Keep an explicit pin if you started with one. If the issuer is unknown, start over with a pinned source. Keep all other options unchanged. Stop on a missing or repeated cursor.

## What failed?

- `InvalidReferenceError`: check the input and site before trying again. `UnsupportedOperationError` means the selected source can't do that job.
- `RateLimitError`: `retryAfter` is in seconds when provided. Respect cancellation rather than scheduling another call.
- `ProvidersFailedError`: inspect `attempts` for the individual providers and errors. A failed walk isn't an empty result. A single failure can also reach the caller directly.

If the first source returns a preview, keep that distinction in your output. Don't present an unverified Nostr event as a signed statement you've checked.
