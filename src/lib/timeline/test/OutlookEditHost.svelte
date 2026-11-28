<!--
  Test host for the outlook's editor (OutlookDetails.edit.svelte.spec.ts): holds the store the
  way the Inspector does and shows the details of the world in it.
-->
<script lang="ts">
  import { PolicyStore } from '$lib/sim-page/policy-store.svelte';
  import type { Day } from '$lib/timelapse/time';
  import type { Calibration } from '$lib/timelapse/types';
  import { outlookViewOf } from '../outlook-view';
  import OutlookDetails from '../OutlookDetails.svelte';
  import type { SimPolicy4 } from '../policy4';
  import type { WorldSetting } from '../world-setting';

  interface Props {
    calibration: Calibration;
    asOf: Day;
    world?: WorldSetting;
    onready?: (store: PolicyStore<SimPolicy4>) => void;
  }

  let { calibration, asOf, world = undefined, onready = undefined }: Props = $props();

  // svelte-ignore state_referenced_locally
  const store = new PolicyStore<SimPolicy4>(
    { schema: 4, kinds: { zoning: [], permitting: [], money: [] } },
    undefined,
    world
  );
  // svelte-ignore state_referenced_locally
  onready?.(store);
</script>

<OutlookDetails
  view={outlookViewOf(calibration, asOf, store.world, true)}
  {calibration}
  {asOf}
  world={store.world}
  onworld={(w, label, coalesce) => store.setWorld(w, label, coalesce)}
/>
