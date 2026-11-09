<script setup lang="ts">
import { version } from "../../../package.json";
</script>

<template>
  <div class="footer-left">
    <p class="console-id footer-id">
      <span class="console-id-tag">ID</span>
      <span>@agntn/socials</span>
      <span class="console-id-sep" aria-hidden="true">/</span>
      <span>v{{ version }}</span>
      <a
        href="https://github.com/agntn/socials/blob/main/LICENSE"
        target="_blank"
        rel="noopener"
        class="footer-license"
        >MIT license</a
      >
    </p>
    <p class="footer-note">
      The posts on the landing were recorded once and are replayed from the repo. The links and
      the fallback order are worked out in your tab. This site never asks X or Reddit anything.
    </p>
  </div>
</template>

<style scoped>
.footer-left {
  display: grid;
  justify-items: start;
  gap: 10px;
  max-width: 40rem;
}
.footer-license {
  color: var(--ui-text-dimmed);
  text-decoration: underline dotted var(--console-line);
  text-underline-offset: 3px;
}
.footer-license:hover {
  color: var(--console-accent);
}
.footer-license:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: 2px;
}
.footer-note {
  margin: 0;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.6;
  color: var(--ui-text-muted);
}
</style>
