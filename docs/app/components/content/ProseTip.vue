<script setup lang="ts">
defineProps<{ title?: string }>();
</script>

<template>
  <SocialsCallout kind="tip" :title="title"><slot mdc-unwrap="p" /></SocialsCallout>
</template>
