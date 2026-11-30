/**
 * The /sim policy in memory (SimPage autosaves it, plan 5): `PolicyStore` keeps the document
 * with undo and redo. `PolicySync` (`src/lib/timeline/policy-sync.svelte.ts`) resolves its brush
 * queries.
 */
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { WorldSetting } from '$lib/timeline/world-setting';

/** One history entry: the policy, world and round setting before a change (or after an undone one). */
type Entry<P> = {
  policy: P;
  world: WorldSetting | undefined;
  rounds: string | undefined;
  label: string;
};

/**
 * The document in memory with undo and redo. Generic: schema 3 (`SimPolicy`, the old page) and
 * schema 4 (`SimPolicy4`, the timeline) share it. The world setting is part of each entry, so
 * one undo reverses a policy change, a world change, a round setting change, or any together
 * (`undoTo`).
 */
export class PolicyStore<P = SimPolicy4> {
  #policy: P;
  #world = $state.raw<WorldSetting | undefined>(undefined);
  #rounds = $state.raw<string | undefined>(undefined);
  /** Each entry is the state before a change, with that change's label. */
  #past = $state.raw<Entry<P>[]>([]);
  /** Each entry is the state after an undone change, with that change's label. */
  #future = $state.raw<Entry<P>[]>([]);
  /** The coalesce key of the latest history entry; cleared by undo and redo. */
  #coalesceKey: string | undefined = undefined;
  #normalize: ((next: P, prev: P) => P) | undefined;

  /**
   * `normalize` settles a changed document before it is recorded (`apply`, `undoTo`). `world` is
   * the document's world setting and round setting at the start (absent by default).
   */
  constructor(
    initial: P,
    normalize?: (next: P, prev: P) => P,
    world?: WorldSetting,
    rounds?: string
  ) {
    this.#policy = $state.raw(initial);
    this.#world = world;
    this.#rounds = rounds;
    this.#normalize = normalize;
  }

  /** Replaced (never mutated) on every change. */
  get policy(): P {
    return this.#policy;
  }

  /** The document's world setting; absent when none is set. */
  get world(): WorldSetting | undefined {
    return this.#world;
  }

  /** The document's round setting (an id); absent when the dataset's default is in force. */
  get rounds(): string | undefined {
    return this.#rounds;
  }

  get canUndo(): boolean {
    return this.#past.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** The label `undo` would undo ("Undo: …", layout ruling 7), or null. */
  get undoLabel(): string | null {
    return this.#past.at(-1)?.label ?? null;
  }

  /** The label `redo` would redo, or null. */
  get redoLabel(): string | null {
    return this.#future.at(-1)?.label ?? null;
  }

  /**
   * Records a change named `label` (for "Undo: …"); clears redo. Runs at once. A change that
   * returns the identical document (`===`) is no change: no entry, no notification. A change
   * with the same `coalesce` key as the latest one, with no undo or redo between, merges
   * into that entry: one undo reverses both, and the entry takes the newer label.
   */
  apply(change: (p: P) => P, label: string, coalesce?: string): void {
    const prev = this.#policy;
    let next = change(prev);
    if (next === prev) return;
    if (this.#normalize) next = this.#normalize(next, prev);
    if (next === prev) return;
    this.#push(next, this.#world, this.#rounds, label, coalesce);
  }

  /**
   * Records a change of the world setting named `label`; the policy is kept. The same world
   * (`===`) is no change. Coalesces as `apply` does.
   */
  setWorld(world: WorldSetting | undefined, label: string, coalesce?: string): void {
    if (world === this.#world) return;
    this.#push(this.#policy, world, this.#rounds, label, coalesce);
  }

  /**
   * Records a change of the round setting named `label`; the policy and world are kept. The same
   * id (`===`) is no change. Coalesces as `apply` does.
   */
  setRounds(rounds: string | undefined, label: string, coalesce?: string): void {
    if (rounds === this.#rounds) return;
    this.#push(this.#policy, this.#world, rounds, label, coalesce);
  }

  /**
   * Replaces the policy, the world and the round setting, and clears undo and redo: a load (the
   * autosave restore), not a change the user can undo (Call 12). An absent `world` or `rounds` is
   * the absent setting.
   */
  reset(p: P, world?: WorldSetting, rounds?: string): void {
    this.#past = [];
    this.#future = [];
    this.#coalesceKey = undefined;
    this.#policy = p;
    this.#world = world;
    this.#rounds = rounds;
  }

  /** Restores the state before the latest change; returns its label, or null if none. */
  undo(): string | null {
    const last = this.#past.at(-1);
    if (!last) return null;
    this.#coalesceKey = undefined;
    this.#past = this.#past.slice(0, -1);
    this.#future = [
      ...this.#future,
      { policy: this.#policy, world: this.#world, rounds: this.#rounds, label: last.label }
    ];
    this.#policy = last.policy;
    this.#world = last.world;
    this.#rounds = last.rounds;
    return last.label;
  }

  /** Reapplies the latest undone change; returns its label, or null if none. */
  redo(): string | null {
    const next = this.#future.at(-1);
    if (!next) return null;
    this.#coalesceKey = undefined;
    this.#future = this.#future.slice(0, -1);
    this.#past = [
      ...this.#past,
      { policy: this.#policy, world: this.#world, rounds: this.#rounds, label: next.label }
    ];
    this.#policy = next.policy;
    this.#world = next.world;
    this.#rounds = next.rounds;
    return next.label;
  }

  /**
   * Undoes until `policy === p` and, with `target`, `world === target.world` and `rounds ===
   * target.rounds` (redo keeps what was undone). If no such state is in the past, records one
   * change to the triple labelled `label`. Without `target` the settings are ignored, and a
   * change keeps the current world and rounds.
   */
  undoTo(
    p: P,
    label: string,
    target?: { world: WorldSetting | undefined; rounds: string | undefined }
  ): void {
    const matches = (policy: P, world: WorldSetting | undefined, rounds: string | undefined) =>
      policy === p && (!target || (world === target.world && rounds === target.rounds));
    if (matches(this.#policy, this.#world, this.#rounds)) return;
    if (this.#past.some((e) => matches(e.policy, e.world, e.rounds))) {
      while (!matches(this.#policy, this.#world, this.#rounds) && this.undo() !== null);
      return;
    }
    const world = target ? target.world : this.#world;
    const rounds = target ? target.rounds : this.#rounds;
    const prev = this.#policy;
    let next = p;
    if (next !== prev && this.#normalize) next = this.#normalize(next, prev);
    if (next === prev && world === this.#world && rounds === this.#rounds) return;
    this.#push(next, world, rounds, label);
  }

  /** Records the state before a change as one entry, then moves to the given state. */
  #push(
    policy: P,
    world: WorldSetting | undefined,
    rounds: string | undefined,
    label: string,
    coalesce?: string
  ): void {
    if (coalesce !== undefined && coalesce === this.#coalesceKey && this.#past.length > 0) {
      const last = this.#past.at(-1)!;
      this.#past = [
        ...this.#past.slice(0, -1),
        { policy: last.policy, world: last.world, rounds: last.rounds, label }
      ];
    } else {
      this.#past = [
        ...this.#past,
        { policy: this.#policy, world: this.#world, rounds: this.#rounds, label }
      ];
    }
    this.#coalesceKey = coalesce;
    this.#future = [];
    this.#policy = policy;
    this.#world = world;
    this.#rounds = rounds;
  }
}
