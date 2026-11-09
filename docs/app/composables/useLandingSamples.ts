import recorded from "../data/samples.json";
import type { Platform, Post } from "@agntn/socials";

/** One recorded call: the link, the record the library returned and the text the tool wrote. */
export interface Sample {
  readonly platform: Platform;
  readonly input: string;
  readonly post: Post;
  readonly text: string;
  /** The forum's own HTML, for the one sample that has any. */
  readonly html?: string;
}

/** The day the responses behind the samples were recorded. */
export const RECORDED_AT: string = recorded.recordedAt;

/** The calls the landing walks through, one per platform. Built by `scripts/samples.mjs`. */
export const SAMPLES = recorded.samples as readonly Sample[];

/**
 * One clock for every landing panel, so they all show the same platform at the same time. The walk
 * pauses on hover and focus and never starts under reduced motion; previous and next always work.
 */
export function useLandingSamples() {
  const tick = ref(0);
  const paused = ref(false);
  const index = computed(() => tick.value % SAMPLES.length);
  const sample = computed(() => SAMPLES[index.value]!);

  let timer: number | undefined;

  /** Wraps at both ends, so previous on the first sample lands on the last one. */
  function step(delta: number) {
    tick.value = (tick.value + delta + SAMPLES.length) % SAMPLES.length;
  }

  function stopWalk() {
    if (timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }

  function startWalk() {
    stopWalk();
    if (!import.meta.client || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    timer = window.setInterval(() => {
      if (!paused.value && !document.hidden) step(1);
    }, 4600);
  }

  onMounted(startWalk);
  onUnmounted(stopWalk);

  return { samples: SAMPLES, sample, index, paused, step };
}
