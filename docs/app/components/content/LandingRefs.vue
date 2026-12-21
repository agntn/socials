<script setup lang="ts">
import { parsePostRef, parseThreadRef } from "@agntn/socials";
import type { Sample } from "../../composables/useLandingSamples";
import { platformView } from "../../utils/platforms";

const props = defineProps<{ sample: Sample }>();
const emit = defineEmits<{ pause: [paused: boolean] }>();

const platform = computed(() => platformView(props.sample.platform));
/** Parsed in this tab, by the same functions `getPost` and `getThread` call first. */
const post = computed(() => parsePostRef(props.sample.input));
const thread = computed(() => props.sample.platform === "telegram" ? undefined : parseThreadRef(props.sample.input));
</script>

<template>
  <section
    class="tool-console landing-refs"
    aria-label="A link, read into a reference"
    @mouseenter="emit('pause', true)"
    @mouseleave="emit('pause', false)"
  >
    <span class="console-cross console-cross-tl" aria-hidden="true">+</span>
    <span class="console-cross console-cross-br" aria-hidden="true">+</span>

    <header class="console-bar">
      <span class="console-title"><span class="console-tag">Call</span>parsePostRef(url)</span>
      <span class="console-meta">{{ platform.name }}</span>
      <span class="console-mark" aria-hidden="true" />
    </header>
    <div class="console-ruler" aria-hidden="true">
      <span :key="sample.platform" class="console-cursor" />
    </div>

    <div class="refs-subject">
      <div :key="sample.platform" class="console-scan" aria-hidden="true" />
      <div class="refs-identity">
        <ConsoleReticle :key="sample.platform" icon="i-lucide-link" />
        <div class="refs-name">
          <span class="console-label"
            >Reference / <span class="console-label-key">{{ platform.name }}</span></span
          >
          <h3>It reads the shape</h3>
          <p class="refs-note">Host for the platform, path for the post. Nothing is fetched yet.</p>
        </div>
      </div>
    </div>

    <dl :key="sample.platform" class="console-readout-rows console-animate refs-rows">
      <div>
        <dt>url</dt>
        <dd>
          <UTooltip :text="sample.input"><span class="refs-line" tabindex="0">{{ sample.input }}</span></UTooltip>
        </dd>
      </div>
      <div>
        <dt>platform</dt>
        <dd class="console-accent">{{ post.platform }}</dd>
      </div>
      <div>
        <dt>post id</dt>
        <dd>{{ post.id }}</dd>
      </div>
      <div>
        <dt>thread id</dt>
        <dd>{{ thread?.id ?? "post only" }}</dd>
      </div>
    </dl>

    <footer class="console-footer console-footer-plain">
      <span>Parsed by @agntn/socials in this tab</span>
    </footer>
  </section>
</template>

<style scoped>
.refs-subject {
  position: relative;
  padding: 18px 20px 4px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='36' height='36'%3E%3Cpath d='M16 18h4m-2-2v4' fill='none' stroke='%23818a94' stroke-opacity='.1'/%3E%3C/svg%3E");
  background-size: 36px 36px;
  background-position: 24px 20px;
}
.refs-subject > :not(.console-scan) {
  position: relative;
}
.refs-identity {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 16px;
  align-items: center;
}
.refs-name {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.refs-name h3 {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 22px;
  font-weight: 500;
  line-height: 1.2;
  color: var(--ui-text-highlighted);
}
.refs-note {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.refs-rows {
  padding: 16px 20px 18px;
}
.landing-refs .refs-rows > div {
  grid-template-columns: 5.5rem minmax(0, 1fr);
}
.landing-refs .refs-rows dt {
  text-transform: none;
  letter-spacing: 0.02em;
}
.refs-line {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (width < 400px) {
  .refs-rows,
  .refs-subject {
    padding-inline: 14px;
  }
  .refs-identity {
    grid-template-columns: 64px minmax(0, 1fr);
    gap: 12px;
  }
}
</style>
