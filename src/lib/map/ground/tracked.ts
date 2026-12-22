// The map's ground as Svelte state: an effect that reads it here runs again when it changes.
import { createSubscriber } from 'svelte/reactivity';
import type { MapGround } from './map-ground';

const subscribers = new WeakMap<MapGround, () => void>();

/** `ground` itself; read in an effect, the effect also runs on each change of its state. */
export function tracked(ground: MapGround): MapGround {
  let subscribe = subscribers.get(ground);
  if (!subscribe) {
    subscribe = createSubscriber((update) => ground.subscribe(update));
    subscribers.set(ground, subscribe);
  }
  subscribe();
  return ground;
}
