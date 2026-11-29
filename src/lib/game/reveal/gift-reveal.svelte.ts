// The gift's current beat, shared by the page, the timeline and the dialog.
import { SvelteSet } from 'svelte/reactivity';
import type { RewardCard } from '../reward-cards';
import { REVEAL_PHASES, type Landing, type RevealPhase } from './plan';

export class GiftReveal {
  readonly name: string;
  readonly cards: readonly RewardCard[];
  readonly landings: readonly Landing[];
  readonly motion: 'full' | 'reduced';
  /** The ids of the rows the cards have not landed on yet; the timeline hides them. */
  readonly withheld = new SvelteSet<string>();
  phase = $state<RevealPhase>('box');

  constructor(o: {
    name: string;
    cards: readonly RewardCard[];
    landings: readonly Landing[];
    motion: 'full' | 'reduced';
  }) {
    this.name = o.name;
    this.cards = o.cards;
    this.landings = o.landings;
    this.motion = o.motion;
    for (const l of o.landings) for (const id of l.target?.policyIds ?? []) this.withheld.add(id);
    if (o.motion === 'reduced') this.phase = 'accept';
  }

  /** Forward only. */
  to(next: RevealPhase): void {
    if (REVEAL_PHASES.indexOf(next) < REVEAL_PHASES.indexOf(this.phase)) {
      throw new RangeError(`the reveal cannot go back from ${this.phase} to ${next}`);
    }
    this.phase = next;
  }

  release(ids: readonly string[]): void {
    for (const id of ids) this.withheld.delete(id);
  }

  settle(): void {
    this.withheld.clear();
    this.phase = 'settled';
  }

  /** The goal is held until the reveal settles. */
  get holdsGoal(): boolean {
    return this.phase !== 'settled';
  }
}
