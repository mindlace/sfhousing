// The lot looks' tokens on the key (`.sfh-map-key`), only while a swatch uses them: MapKeyControl
// provides the count, each look swatch (`KeySwatch`) holds one while mounted. On /sim and Paint,
// whose keys draw no look, the control injects nothing for them.
import { getContext, onDestroy, setContext } from 'svelte';
import type { Swatch } from './rows';

const KEY = Symbol('sfh-key-look-tokens');

/** The swatch kinds drawn in the lot looks' tokens. */
export const LOOK_SWATCHES: readonly Swatch['kind'][] = [
  'outline',
  'tape',
  'sand',
  'slab',
  'stalled',
  'tag',
  'shared'
];

export interface LookTokenUse {
  /** How many mounted swatches use the look tokens. */
  readonly users: number;
}

/** MapKeyControl: the count its look swatches hold. */
export function provideLookTokens(): LookTokenUse {
  let users = $state(0);
  const use = {
    get users() {
      return users;
    },
    hold() {
      users++;
      return () => {
        users--;
      };
    }
  };
  setContext(KEY, use);
  return use;
}

/** KeySwatch: holds the look tokens while mounted when `kind` is a look's; nothing otherwise. */
export function useLookTokens(kind: Swatch['kind']): void {
  if (!LOOK_SWATCHES.includes(kind)) return;
  const use = getContext<{ hold(): () => void } | undefined>(KEY);
  if (!use) return;
  onDestroy(use.hold());
}
