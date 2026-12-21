<script setup lang="ts">
import { spellOut } from "../../utils/format";
import { OPERATION_LABELS, PLATFORMS, PROVIDERS } from "../../utils/platforms";

/** The registry as bands, one per platform, each provider a cell in fallback order. */
const bands = PLATFORMS.map((platform) => ({
  platform,
  providers: PROVIDERS.filter((provider) => provider.platform.key === platform.key),
}));
</script>

<template>
  <div class="tool-console console-wide landing-registry">
    <span class="console-cross console-cross-tl" aria-hidden="true">+</span>
    <span class="console-cross console-cross-br" aria-hidden="true">+</span>
    <header class="console-bar">
      <span class="console-title"><span class="console-tag">Call</span>listProviders()</span>
      <span class="console-meta">{{ PROVIDERS.length }} sources · {{ PLATFORMS.length }} platforms</span>
      <span class="console-mark" aria-hidden="true" />
    </header>
    <div class="console-ruler" aria-hidden="true" />

    <div class="registry-body">
      <div class="registry-copy">
        <h2 class="registry-title">Who actually answers</h2>
        <p class="registry-lead">
          A provider here is one real source, not a category. The platform's own API where it has
          one, a public proxy where it doesn't, an archive for the day both are down. The first in
          each row is the one a call tries first. Muted sources sit this one out unless you name them.
        </p>
      </div>

      <div v-for="band in bands" :key="band.platform.key" class="registry-band">
        <p class="console-label console-rule-title">
          <span
            >{{ band.platform.name }}
            <span aria-hidden="true">[ {{ spellOut(band.providers.length) }} {{ band.providers.length === 1 ? "source" : "sources" }} ]</span></span
          >
          <span class="console-mark" aria-hidden="true" />
        </p>
        <ul class="registry-cells">
          <li v-for="(provider, place) in band.providers" :key="provider.key">
            <UTooltip
              :text="`${provider.operations.map((operation) => OPERATION_LABELS[operation]).join(' · ')}${provider.explicitOnly ? ' · explicit only' : ''}`"
            >
              <NuxtLink
                :to="band.platform.to"
                class="registry-cell"
                :data-first="place === 0 && !provider.explicitOnly ? '' : undefined"
                :data-explicit="provider.explicitOnly ? '' : undefined"
              >
                <UIcon :name="band.platform.icon" class="registry-glyph" aria-hidden="true" />
                <span class="registry-name">{{ provider.key }}</span>
                <span class="registry-host">{{ provider.host }}</span>
                <span class="registry-node" aria-hidden="true" />
              </NuxtLink>
            </UTooltip>
          </li>
        </ul>
      </div>
    </div>

    <footer class="console-footer console-footer-plain">
      <span>Read from the registry</span>
      <NuxtLink to="/providers" class="registry-link"><span aria-hidden="true">→ </span>every provider</NuxtLink>
    </footer>
  </div>
</template>

<style scoped>
.registry-body {
  display: grid;
  gap: 18px;
  padding: 24px 24px 26px;
}
.registry-copy {
  display: grid;
  gap: 10px;
  max-width: 44rem;
}
.registry-title {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 28px;
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}
.registry-lead {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.65;
  color: var(--ui-text-muted);
}
.registry-band {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.registry-band > .console-rule-title {
  margin: 0;
}
.registry-cells {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr));
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.registry-cell {
  display: grid;
  grid-template-columns: 16px minmax(0, auto) minmax(0, 1fr) 7px;
  gap: 10px;
  align-items: center;
  height: 36px;
  padding: 0 12px;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 36px;
  color: var(--ui-text-muted);
  background: var(--ui-bg);
  box-shadow: inset 0 0 0 1px var(--console-line);
  transition: color 0.15s ease;
}
.registry-glyph {
  width: 14px;
  height: 14px;
  color: var(--ui-text-dimmed);
}
.registry-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-text-highlighted);
}
.registry-host {
  overflow: hidden;
  font-size: 11px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-text-dimmed);
}
.registry-node {
  width: 7px;
  height: 7px;
  box-shadow: inset 0 0 0 1px var(--console-corner);
}
.registry-cell[data-first] .registry-node {
  background: var(--console-accent);
  box-shadow: none;
}
.registry-cell[data-explicit] .registry-name {
  color: var(--ui-text-muted);
}
.registry-cell:hover {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--console-accent) 55%, transparent);
}
.registry-cell:hover .registry-glyph {
  color: var(--console-accent);
}
.registry-cell:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: 2px;
}
.registry-link {
  color: var(--ui-text-highlighted);
}
.registry-link:hover {
  color: var(--console-accent);
}
.registry-link:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: 3px;
}
@media (width < 640px) {
  .registry-body {
    padding: 18px 14px 20px;
  }
  .registry-title {
    font-size: 24px;
  }
  .registry-band > .console-rule-title > .console-mark {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .registry-cell {
    transition: none;
  }
}
</style>
