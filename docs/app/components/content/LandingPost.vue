<script setup lang="ts">
import { RECORDED_AT, type Sample } from "../../composables/useLandingSamples";
import { platformView } from "../../utils/platforms";

const props = defineProps<{ samples: readonly Sample[]; index: number }>();
const emit = defineEmits<{ step: [delta: number]; pause: [paused: boolean] }>();

const sample = computed(() => props.samples[props.index]!);
const platform = computed(() => platformView(sample.value.platform));
const call = computed(() => `socials post ${sample.value.input}`);

/**
 * What stands for the post in one line: its title, or the start of its text.
 *
 * @param {Sample} entry - A recorded sample.
 * @returns {string} The line.
 */
function headline(entry: Sample): string {
  return entry.post.title ?? entry.post.text.split("\n")[0] ?? "";
}

/**
 * The rows of the readout. A count the source never reported says so instead of showing a zero.
 *
 * @param {Sample} entry - A recorded sample.
 * @returns {{ label: string; value: string; accent?: boolean }[]} Label and value pairs.
 */
function rows(entry: Sample): { label: string; value: string; accent?: boolean }[] {
  const { post } = entry;
  const count = (value: number | undefined) => (value === undefined ? "not reported" : value.toLocaleString("en-US"));
  return [
    { label: "provider", value: post.provider, accent: true },
    { label: "id", value: post.id },
    { label: "posted", value: (post.createdAt ?? "").slice(0, 10) || "not reported" },
    { label: "replies", value: count(post.replies) },
    { label: "likes", value: count(post.likes) },
  ];
}
</script>

<template>
  <section
    class="tool-console console-wide landing-post"
    aria-label="One post from each platform, as the library returns it"
    @mouseenter="emit('pause', true)"
    @mouseleave="emit('pause', false)"
    @focusin="emit('pause', true)"
    @focusout="emit('pause', false)"
  >
    <span class="console-cross console-cross-tl" aria-hidden="true">+</span>
    <span class="console-cross console-cross-br" aria-hidden="true">+</span>

    <header class="console-bar">
      <UTooltip :text="call">
        <span class="console-title post-call" tabindex="0"
          ><span class="console-tag">Call</span>socials post
          <Transition name="socials-roll" mode="out-in"
            ><span :key="sample.platform" class="socials-roll-slot tok-str">{{ sample.input }}</span></Transition
          ></span
        >
      </UTooltip>
      <span class="console-meta"
        >recorded {{ RECORDED_AT }} · {{ String(index + 1).padStart(2, "0") }} /
        {{ String(samples.length).padStart(2, "0") }}</span
      >
      <span class="console-mark" aria-hidden="true" />
    </header>
    <div class="console-ruler" aria-hidden="true">
      <span :key="sample.platform" class="console-cursor" />
    </div>

    <div class="console-band console-subject-band post-subject">
      <div :key="sample.platform" class="console-scan" aria-hidden="true" />
      <div class="post-left">
        <div class="console-identity-block">
          <ConsoleReticle :key="sample.platform" :icon="platform.icon" />
          <!-- Every sample sits in the same cell, hidden, so the band keeps the tallest one's height. -->
          <div class="post-names">
            <div
              v-for="other in samples"
              :key="other.platform"
              class="console-name"
              :class="{ 'post-sizer': other.platform !== sample.platform }"
              :aria-hidden="other.platform !== sample.platform ? 'true' : undefined"
            >
              <span class="console-label"
                >Post / <span class="console-label-key">{{ platformView(other.platform).name }}</span></span
              >
              <h3>@{{ other.post.author.handle }}</h3>
              <p class="console-about post-headline">{{ headline(other) }}</p>
            </div>
          </div>
        </div>

        <div class="post-quote">
          <p class="console-label console-rule-title">
            <span>Text <span aria-hidden="true">[ as the library returns it ]</span></span>
            <span class="console-mark" aria-hidden="true" />
          </p>
          <p :key="sample.platform" class="post-text">{{ sample.post.text || sample.post.link }}</p>
        </div>
      </div>

      <div class="console-readout">
        <svg class="console-link" viewBox="0 0 32 40" fill="none" aria-hidden="true">
          <circle cx="3" cy="12" r="2.5" />
          <path d="M5.5 12H14L22 20H32" />
        </svg>
        <dl :key="sample.platform" class="console-readout-rows console-animate">
          <div v-for="(row, position) in rows(sample)" :key="row.label" :style="{ animationDelay: `${position * 45}ms` }">
            <dt>{{ row.label }}</dt>
            <dd :class="{ 'console-accent': row.accent }">
              <UTooltip :text="row.value">
                <span class="post-line" tabindex="0">{{ row.value }}</span>
              </UTooltip>
            </dd>
          </div>
        </dl>
        <div class="console-gauge" :aria-label="`Platform ${index + 1} of ${samples.length}`">
          <span class="console-ticks" aria-hidden="true">
            <span
              v-for="(other, position) in samples"
              :key="other.platform"
              :class="other.platform === sample.platform ? 'console-tick-open' : 'console-tick-closed'"
              :style="{ animationDelay: `${position * 12}ms` }"
            />
          </span>
          <span class="console-gauge-read">platform {{ index + 1 }} / {{ samples.length }}</span>
        </div>
      </div>
    </div>

    <ConsoleResponse
      :title="`socials post · ${platform.name}`"
      :text="sample.text"
      label="Full tool response"
      source="content[0].text"
      description="What socials_post_get hands a model for this link: every fact a follow-up call needs, then the text."
    />

    <footer class="console-footer console-footer-plain">
      <NuxtLink :to="platform.to" class="post-link"
        ><span aria-hidden="true">→ </span>{{ platform.name }}<span> · {{ platform.to }}</span></NuxtLink
      >
      <div class="console-controls" aria-label="Sample platforms">
        <UButton
          color="neutral"
          variant="subtle"
          square
          icon="i-lucide-chevron-left"
          aria-label="Previous platform"
          @click="emit('step', -1)"
        />
        <span>Platform</span>
        <UButton
          color="neutral"
          variant="subtle"
          square
          icon="i-lucide-chevron-right"
          aria-label="Next platform"
          @click="emit('step', 1)"
        />
      </div>
    </footer>
  </section>
</template>

<style scoped>
.post-call {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.post-names {
  display: grid;
  min-width: 0;
}
.post-names > .console-name {
  grid-area: 1 / 1;
  min-width: 0;
}
.post-sizer {
  visibility: hidden;
}
.post-headline {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}
.post-line {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.landing-post :deep(.console-readout-rows > div) {
  grid-template-columns: 6rem minmax(0, 1fr);
}
.landing-post :deep(.console-readout-rows dt) {
  text-transform: none;
  letter-spacing: 0.02em;
}
/* The left column: who wrote it, then what they wrote, on a solid ground so the grid stays behind. */
.post-left {
  display: grid;
  gap: 18px;
  min-width: 0;
}
.post-quote {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.post-quote > .console-rule-title {
  margin: 0 0 2px;
}
/* Five lines for every sample, so the instrument never changes height between platforms. */
.post-text {
  height: calc(1.6em * 5 + 20px);
  margin: 0;
  padding: 10px 12px;
  overflow: hidden;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text);
  white-space: pre-line;
  overflow-wrap: anywhere;
  background: var(--ui-bg);
  box-shadow: inset 0 0 0 1px var(--console-line);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 2.2em), transparent);
}
@container (width >= 46rem) {
  .post-subject > .console-readout {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    align-self: stretch;
  }
  .post-subject :deep(.console-readout-rows) {
    grid-auto-rows: minmax(2.5rem, 1fr);
  }
  .post-subject :deep(.console-readout-rows > div) {
    align-items: center;
  }
}
.post-link {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-text-highlighted);
}
.post-link > span:last-child {
  color: var(--ui-text-dimmed);
}
.post-link:hover {
  color: var(--console-accent);
}
.post-link:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: 3px;
}
@media (width < 640px) {
  .post-quote > .console-rule-title > .console-mark {
    display: none;
  }
}
</style>
