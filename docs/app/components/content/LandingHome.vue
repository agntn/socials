<script setup lang="ts">
const { samples, sample, index, paused, step } = useLandingSamples();
</script>

<template>
  <div class="socials-landing not-prose">
    <LandingHero :samples="samples" :index="index" @step="step" @pause="paused = $event" />

    <LandingFeature
      title="A link is the whole question"
      to="/guide/links"
      link="Links and ids"
      :checks="[
        'A fxtwitter.com or old.reddit.com link is still that post',
        'A post link opens its thread, except on Telegram and Discourse /posts links',
        'A bare id works too, once you say which platform',
      ]"
    >
      You have a URL. Somebody pasted it in a chat, or a search turned it up. That's all this needs.
      The host says which platform, the path says what it points at, and
      <code class="socials-code">getPost</code>, <code class="socials-code">getThread</code> or
      <code class="socials-code">getAccount</code> take it from there. No platform flag, no id
      surgery, no reading four API docs to learn where the comment id hides.
      <template #visual>
        <LandingRefs :sample="sample" @pause="paused = $event" />
      </template>
    </LandingFeature>

    <LandingFeature
      title="One door shut? Try the next"
      to="/guide/fallback"
      link="Fallback and errors"
      :checks="[
        'Sources are walked in order, live ones before archives',
        'A throttled or broken source is skipped, not fatal',
        'Not found means every source said so',
      ]"
      reverse
    >
      Free sources have bad days. A proxy answers 404 for an account that exists. Reddit decides you
      have asked enough for this half minute. So every platform has a queue, and a call walks it
      until somebody answers. The post tells you who did, in
      <code class="socials-code">provider</code>. Want one source and no walking? Name it.
      <template #visual>
        <LandingFallback :sample="sample" @pause="paused = $event" />
      </template>
    </LandingFeature>

    <LandingFeature
      title="Text a model can read"
      to="/guide/library#what-a-post-looks-like"
      link="What a post looks like"
      :checks="[
        'Quotes, lists and links survive as plain text',
        'Windows-1252 bytes come out as the letters they are',
        'Escape codes a stranger posted never reach your terminal',
      ]"
    >
      A forum post is a table inside a table with the text somewhere in the middle. Feed that to a
      model and it pays for every <code class="socials-code">&lt;br /&gt;</code>. Here the markup is
      flattened once, in one pass, and what's left is the post. On the right is Satoshi's last
      post on the forum, before and after.
      <template #visual>
        <LandingFlatten />
      </template>
    </LandingFeature>

    <section class="socials-section">
      <div class="mx-auto w-full max-w-[var(--ui-container)] px-8 py-20 sm:px-12 lg:px-16">
        <LandingProviders />
      </div>
    </section>

    <section class="socials-section">
      <div class="mx-auto w-full max-w-[var(--ui-container)] px-8 py-20 sm:px-12 lg:px-16">
        <LandingStart />
      </div>
    </section>
  </div>
</template>
