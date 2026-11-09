<script setup lang="ts">
import rootPackage from "../../../../package.json";
import type { Sample } from "../../composables/useLandingSamples";
import { PLATFORMS, PROVIDERS } from "../../utils/platforms";

defineProps<{ samples: readonly Sample[]; index: number }>();
const emit = defineEmits<{ step: [delta: number]; pause: [paused: boolean] }>();

const INSTALL = "pnpm add @agntn/socials";
/** Sources that want a key before they answer. The registry says, not this file. */
const KEYED = PROVIDERS.filter((provider) => !provider.keyless).length;
const { copied, copy } = useCopied();
</script>

<template>
  <header class="socials-hero hero-page">
    <div class="hero-zone">
      <span class="hero-cross hero-cross-tl" aria-hidden="true">+</span>
      <span class="hero-cross hero-cross-tr" aria-hidden="true">+</span>
      <span class="hero-bracket hero-bracket-l" aria-hidden="true" />
      <span class="hero-bracket hero-bracket-r" aria-hidden="true" />

      <p class="console-id">
        <span class="console-id-tag">ID</span>
        <span>@agntn/socials</span>
        <span class="console-id-sep" aria-hidden="true">/</span>
        <span>v{{ rootPackage.version }}</span>
      </p>

      <h1 class="hero-title">Paste the link. <span>Get the post.</span></h1>
      <p class="hero-lead">
        X wants a paid key for a single post. Reddit answers JSON with a 403. Bitcointalk never had
        an API to begin with. Your agent just wants to read what somebody wrote. So this knows which
        door is still open on each platform, and when that one is shut, it tries the next.
      </p>

      <dl class="hero-metrics">
        <div>
          <dt>Platforms</dt>
          <dd>{{ PLATFORMS.length }}</dd>
          <dd class="hero-metric-sub">{{ PLATFORMS.map((platform) => platform.name).join(" · ") }}</dd>
        </div>
        <div>
          <dt>Sources</dt>
          <dd>{{ PROVIDERS.length }}</dd>
          <dd class="hero-metric-sub">live ones first, archives behind them</dd>
        </div>
        <div>
          <dt>Keys needed</dt>
          <dd class="hero-metric-accent">{{ KEYED }}</dd>
          <dd class="hero-metric-sub">{{ KEYED === 0 ? "nothing to sign up for" : "read from the environment" }}</dd>
        </div>
      </dl>

      <div class="console-actions">
        <UButton to="/guide" color="primary" variant="solid" trailing-icon="i-lucide-arrow-right" label="Get started" />
        <UButton
          to="https://github.com/agntn/socials"
          target="_blank"
          color="neutral"
          variant="outline"
          icon="i-simple-icons-github"
          label="Star on GitHub"
        />
      </div>
      <div class="console-install">
        <span class="console-install-tag">Install</span>
        <code><span class="console-install-prompt">$</span> {{ INSTALL }}</code>
        <UButton
          color="neutral"
          variant="subtle"
          :icon="copied === 'install' ? 'i-lucide-check' : 'i-lucide-copy'"
          :aria-label="copied === 'install' ? 'Copied' : 'Copy install command'"
          @click="copy('install', INSTALL)"
        />
      </div>
    </div>

    <!-- One link per platform, and what the library returned for it. -->
    <div class="hero-instrument">
      <svg class="hero-circuit" viewBox="0 0 160 56" aria-hidden="true">
        <path class="hero-circuit-rail" d="M80 0V16L96 32V56" />
        <path :key="index" class="hero-circuit-live" d="M80 0V16L96 32V56" pathLength="1" />
        <path class="hero-circuit-seg" d="M96 38V48" />
        <rect class="hero-circuit-node" x="92.5" y="52.5" width="7" height="7" />
      </svg>
      <span class="hero-circuit-tag" aria-hidden="true">getPost(url)</span>
      <LandingPost :samples="samples" :index="index" @step="emit('step', $event)" @pause="emit('pause', $event)" />
    </div>
  </header>
</template>
