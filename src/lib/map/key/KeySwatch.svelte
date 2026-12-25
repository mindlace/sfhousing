<!--
  One map key swatch, drawn from its tokens through the `--map-*` custom properties (set on
  `.sfh-map-key` by MapKeyControl, `timelineTokenCss`). Decorative: the row's words carry the
  meaning, so it is aria-hidden. Ghost: a tinted outline per token; solid: filled squares; bar: a
  stage bar (a gradient for several tokens); mark: a diamond in its token. The lot looks: outline,
  a plain outline; tape, a border striped in its two tokens; sand, its first token dotted with its
  second; slab, its first token edged in its second; stalled, floors in its first token lined in
  its second under a dashed outline in its third; tag, "+4" in its second token on a pill in its
  first; shared, an upward triangle in its token (the mark of a building on a shared lot).
-->
<script lang="ts">
  import type { Swatch } from './rows';
  import { useLookTokens } from './look-tokens.svelte';

  interface Props {
    swatch: Swatch;
  }
  let { swatch }: Props = $props();
  // A swatch's kind is fixed for its life (each row keys its own).
  // svelte-ignore state_referenced_locally
  useLookTokens(swatch.kind);

  /** palette.ts's own rule for a token's custom property. */
  const prop = (name: string) => `--map-${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`;
  const color = (name: string) => `var(${prop(name)})`;

  function barBackground(tokens: string[]): string {
    return tokens.length === 1
      ? color(tokens[0])
      : `linear-gradient(to right, ${tokens.map(color).join(', ')})`;
  }
</script>

<span
  class="flex w-7 shrink-0 items-center justify-center gap-px"
  aria-hidden="true"
  data-swatch={swatch.kind}
>
  {#if swatch.kind === 'ghost'}
    {#each swatch.tokens as token (token)}
      <span
        class="inline-block h-4 w-7 rounded-sm border-2"
        data-token={token}
        style:background="color-mix(in srgb, {color(token)} 40%, transparent)"
        style:border-color={color(token)}
      ></span>
    {/each}
  {:else if swatch.kind === 'solid'}
    <span class="flex">
      {#each swatch.tokens as token (token)}
        <span
          class="inline-block h-4 first:rounded-l-sm last:rounded-r-sm {swatch.tokens.length > 2
            ? 'w-1'
            : 'w-3.5'}"
          data-token={token}
          style:background={color(token)}
        ></span>
      {/each}
    </span>
  {:else if swatch.kind === 'bar'}
    <span
      class="inline-block h-2 w-7 rounded-sm border"
      data-token={swatch.tokens.join(' ')}
      style:background={barBackground(swatch.tokens)}
      style:border-color={color('tl-bar-edge')}
    ></span>
  {:else if swatch.kind === 'outline'}
    <span
      class="inline-block h-4 w-7 rounded-sm border-2"
      data-token={swatch.tokens[0]}
      style:border-color={color(swatch.tokens[0])}
    ></span>
  {:else if swatch.kind === 'tape'}
    <span
      class="inline-block h-4 w-7 border-[3px] border-solid"
      data-token={swatch.tokens.join(' ')}
      style:border-image="repeating-linear-gradient(45deg, {color(swatch.tokens[0])} 0 3px, {color(
        swatch.tokens[1]
      )} 3px 6px) 3"
    ></span>
  {:else if swatch.kind === 'sand'}
    <span
      class="inline-block h-4 w-7 rounded-sm"
      data-token={swatch.tokens.join(' ')}
      style:background-color={color(swatch.tokens[0])}
      style:background-image="radial-gradient({color(swatch.tokens[1])} 0.75px, transparent 1.25px)"
      style:background-size="4px 4px"
    ></span>
  {:else if swatch.kind === 'slab'}
    <span
      class="inline-block h-4 w-7 rounded-sm border-2"
      data-token={swatch.tokens.join(' ')}
      style:background-color={color(swatch.tokens[0])}
      style:border-color={color(swatch.tokens[1])}
    ></span>
  {:else if swatch.kind === 'stalled'}
    <span class="flex h-4 w-5 flex-col" data-token={swatch.tokens.join(' ')}>
      <span
        class="block h-2 border border-b-0 border-dashed"
        data-part="unbuilt"
        style:border-color={color(swatch.tokens[2])}
      ></span>
      <span
        class="block h-2"
        data-part="floors"
        style:background-color={color(swatch.tokens[0])}
        style:background-image="repeating-linear-gradient(to bottom, transparent 0 2px, {color(
          swatch.tokens[1]
        )} 2px 3px)"
      ></span>
    </span>
  {:else if swatch.kind === 'tag'}
    <span
      class="inline-block rounded-full px-1 text-[9px] leading-3 font-semibold"
      data-part="pill"
      data-token={swatch.tokens.join(' ')}
      style:background-color={color(swatch.tokens[0])}
      style:color={color(swatch.tokens[1])}
    >
      +4
    </span>
  {:else if swatch.kind === 'shared'}
    <span
      class="inline-block h-3.5 w-3.5"
      data-part="triangle"
      data-token={swatch.tokens[0]}
      style:background-color={color(swatch.tokens[0])}
      style:clip-path="polygon(50% 0, 100% 100%, 0 100%)"
    ></span>
  {:else}
    <!-- A diamond in its token. -->
    {#each swatch.tokens as token (token)}
      <span
        class="inline-block h-2 w-2 rotate-45"
        data-token={token}
        style:background={color(token)}
      ></span>
    {/each}
  {/if}
</span>
