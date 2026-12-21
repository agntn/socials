<script setup lang="ts">
import { htmlToText } from "#socials/text";
import { SAMPLES } from "../../composables/useLandingSamples";

/** The one sample that keeps its raw HTML: a Bitcointalk post, exactly as the forum served it. */
const sample = SAMPLES.find((entry) => entry.html !== undefined)!;
const html = sample.html ?? "";
/** Flattened in this tab by the function every HTML source goes through. */
const text = htmlToText(html);
</script>

<template>
  <section class="tool-console landing-flat" aria-label="Forum HTML, before and after flattening">
    <span class="console-cross console-cross-tl" aria-hidden="true">+</span>
    <span class="console-cross console-cross-br" aria-hidden="true">+</span>

    <header class="console-bar">
      <span class="console-title"><span class="console-tag">Log</span>bitcointalk · msg {{ sample.post.id }}</span>
      <span class="console-meta">@{{ sample.post.author.handle }}</span>
      <span class="console-mark" aria-hidden="true" />
    </header>
    <div class="console-ruler" aria-hidden="true" />

    <div class="flat-body">
      <p class="console-label console-rule-title">
        <span>Before <span aria-hidden="true">[ {{ html.length }} characters of markup ]</span></span>
        <span class="console-mark" aria-hidden="true" />
      </p>
      <p class="flat-pane flat-in">{{ html }}</p>
      <p class="console-label console-rule-title">
        <span>After <span aria-hidden="true">[ {{ text.length }} characters of post ]</span></span>
        <span class="console-mark" aria-hidden="true" />
      </p>
      <p class="flat-pane flat-out">{{ text }}</p>
    </div>

    <footer class="console-footer console-footer-plain">
      <span>Flattened by @agntn/socials in this tab</span>
    </footer>
  </section>
</template>

<style scoped>
.flat-body {
  display: grid;
  gap: 10px;
  padding: 14px 20px 18px;
}
.flat-body > .console-rule-title {
  margin: 0;
}
.flat-pane {
  height: calc(1.7em * 5 + 16px);
  margin: 0;
  padding: 8px 12px;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  background: var(--ui-bg);
  box-shadow: inset 0 0 0 1px var(--console-line);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 2.4em), transparent);
}
.flat-in {
  font-family: var(--font-mono);
  color: var(--ui-text-dimmed);
}
.flat-out {
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
  height: calc(1.6em * 5 + 16px);
  color: var(--ui-text-highlighted);
  white-space: pre-line;
}
@media (width < 400px) {
  .flat-body {
    padding-inline: 14px;
  }
}
</style>
