<script setup lang="ts">
import { candidates } from "@agntn/socials";
import type { Sample } from "../../composables/useLandingSamples";
import { OPERATION_LABELS, OPERATIONS, platformView } from "../../utils/platforms";

const props = defineProps<{ sample: Sample }>();
const emit = defineEmits<{ pause: [paused: boolean] }>();

const platform = computed(() => platformView(props.sample.platform));
/** The queue for each operation on this platform, read from the registry in this tab. */
const queues = computed(() =>
  OPERATIONS.map((operation) => ({
    operation,
    label: OPERATION_LABELS[operation],
    providers: candidates({ platform: props.sample.platform, capability: operation }),
  })),
);
</script>

<template>
  <section
    class="tool-console landing-queue"
    aria-label="Who answers for each operation, in order"
    @mouseenter="emit('pause', true)"
    @mouseleave="emit('pause', false)"
  >
    <span class="console-cross console-cross-tl" aria-hidden="true">+</span>
    <span class="console-cross console-cross-br" aria-hidden="true">+</span>

    <header class="console-bar">
      <span class="console-title"><span class="console-tag">Call</span>candidates({ platform, capability })</span>
      <span class="console-meta">{{ platform.name }}</span>
      <span class="console-mark" aria-hidden="true" />
    </header>
    <div class="console-ruler" aria-hidden="true">
      <span :key="sample.platform" class="console-cursor" />
    </div>

    <div class="queue-body">
      <p class="console-label console-rule-title">
        <span
          >Queue <span aria-hidden="true">[ first to answer wins ]</span
          ><span class="sr-only"> for {{ platform.name }}</span></span
        >
        <span class="console-mark" aria-hidden="true" />
      </p>
      <dl :key="sample.platform" class="console-readout-rows console-animate queue-rows">
        <div v-for="(queue, position) in queues" :key="queue.operation" :style="{ animationDelay: `${position * 45}ms` }">
          <dt>{{ queue.label }}</dt>
          <dd class="queue-chain">
            <template v-for="(provider, place) in queue.providers" :key="provider">
              <span v-if="place > 0" class="queue-arrow" aria-hidden="true">→</span>
              <span :class="place === 0 ? 'queue-first' : 'queue-next'">{{ provider }}</span>
            </template>
            <span v-if="queue.providers.length === 0" class="queue-none">nobody serves this</span>
          </dd>
        </div>
      </dl>
      <p class="queue-note">{{ platform.note }}</p>
    </div>

    <footer class="console-footer console-footer-plain">
      <span>Order read from the registry in this tab</span>
    </footer>
  </section>
</template>

<style scoped>
.queue-body {
  display: grid;
  gap: 12px;
  padding: 14px 20px 18px;
}
.landing-queue .queue-rows > div {
  grid-template-columns: 7rem minmax(0, 1fr);
}
.landing-queue .queue-rows dt {
  text-transform: none;
  letter-spacing: 0.02em;
}
.queue-chain {
  display: flex;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.queue-chain > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.queue-first {
  flex: none;
  color: var(--console-accent);
}
.queue-next {
  color: var(--ui-text-muted);
}
.queue-arrow {
  flex: none;
  color: var(--ui-text-dimmed);
}
.queue-none {
  color: var(--ui-text-dimmed);
}
/* Narrow, a queue of three wraps. Every row keeps two lines so the panel holds its height. */
@media (width < 640px) {
  .queue-chain {
    flex-wrap: wrap;
    align-content: center;
    row-gap: 0;
    height: 3.4em;
    white-space: normal;
  }
}
/* Two lines for every platform, so the panel keeps its height through the walk. */
.queue-note {
  height: 3em;
  margin: 0;
  overflow: hidden;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
@media (width < 400px) {
  .queue-body {
    padding-inline: 14px;
  }
  .landing-queue .queue-rows > div {
    grid-template-columns: 5.75rem minmax(0, 1fr);
  }
}
</style>
