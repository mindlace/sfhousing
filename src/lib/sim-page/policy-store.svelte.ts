/**
 * The /sim policy in memory (SimPage autosaves it, plan 5): `PolicyStore` keeps the document
 * with undo and redo. `PolicySync` (`src/lib/timeline/policy-sync.svelte.ts`) resolves its brush
 * queries.
 */
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { WorldSetting } from '$lib/timeline/world-setting';

/** One history entry: the policy and world before a change (or after an undone one). */
type Entry<P> = { policy: P; world: WorldSetting | undefined; label: string };

/**
 * The document in memory with undo and redo. Generic: schema 3 (`SimPolicy`, the old page) and
 * schema 4 (`SimPolicy4`, the timeline) share it. The world setting is part of each entry, so
 * one undo reverses a policy change, a world change, or both (`undoTo`).
 */
export class PolicyStore<P = SimPolicy4> {
  #policy: P;
  #world = $state.raw<WorldSetting | undefined>(undefined);
  /** Each entry is the state before a change, with that change's label. */
  #past = $state.raw<Entry<P>[]>([]);
  /** Each entry is the state after an undone change, with that change's label. */
  #future = $state.raw<Entry<P>[]>([]);
  /** The coalesce key of the latest history entry; cleared by undo and redo. */
  #coalesceKey: string | undefined = undefined;
  #normalize: ((next: P, prev: P) => P) | undefined;

  /**
   * `normalize` settles a changed document before it is recorded (`apply`, `undoTo`). `world` is
   * the document's world setting at the start (absent by default).
   */
  constructor(initial: P, normalize?: (next: P, prev: P) => P, world?: WorldSetting) {
    this.#policy = $state.raw(initial);
    this.#world = world;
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
    this.#push(next, this.#world, label, coalesce);
  }

  /**
   * Records a change of the world setting named `label`; the policy is kept. The same world
   * (`===`) is no change. Coalesces as `apply` does.
   */
  setWorld(world: WorldSetting | undefined, label: string, coalesce?: string): void {
    if (world === this.#world) return;
    this.#push(this.#policy, world, label, coalesce);
  }

  /**
   * Replaces the policy and the world, and clears undo and redo: a load (the autosave restore),
   * not a change the user can undo (Call 12). An absent `world` is the absent setting.
   */
  reset(p: P, world?: WorldSetting): void {
    this.#past = [];
    this.#future = [];
    this.#coalesceKey = undefined;
    this.#policy = p;
    this.#world = world;
  }

  /** Restores the state before the latest change; returns its label, or null if none. */
  undo(): string | null {
    const last = this.#past.at(-1);
    if (!last) return null;
    this.#coalesceKey = undefined;
    this.#past = this.#past.slice(0, -1);
    this.#future = [
      ...this.#future,
      { policy: this.#policy, world: this.#world, label: last.label }
    ];
    this.#policy = last.policy;
    this.#world = last.world;
    return last.label;
  }

  /** Reapplies the latest undone change; returns its label, or null if none. */
  redo(): string | null {
    const next = this.#future.at(-1);
    if (!next) return null;
    this.#coalesceKey = undefined;
    this.#future = this.#future.slice(0, -1);
    this.#past = [...this.#past, { policy: this.#policy, world: this.#world, label: next.label }];
    this.#policy = next.policy;
    this.#world = next.world;
    return next.label;
  }

  /**
   * Undoes until `policy === p` and, with `target`, `world === target.world` (redo keeps what was
   * undone). If no such state is in the past, records one change to the pair labelled `label`.
   * Without `target` the world is ignored, and a pair change keeps the current world.
   */
  undoTo(p: P, label: string, target?: { world: WorldSetting | undefined }): void {
    const matches = (policy: P, world: WorldSetting | undefined) =>
      policy === p && (!target || world === target.world);
    if (matches(this.#policy, this.#world)) return;
    if (this.#past.some((e) => matches(e.policy, e.world))) {
      while (!matches(this.#policy, this.#world) && this.undo() !== null);
      return;
    }
    const world = target ? target.world : this.#world;
    const prev = this.#policy;
    let next = p;
    if (next !== prev && this.#normalize) next = this.#normalize(next, prev);
    if (next === prev && world === this.#world) return;
    this.#push(next, world, label);
  }

  /** Records the state before a change as one entry, then moves to `policy` and `world`. */
  #push(policy: P, world: WorldSetting | undefined, label: string, coalesce?: string): void {
    if (coalesce !== undefined && coalesce === this.#coalesceKey && this.#past.length > 0) {
      const last = this.#past.at(-1)!;
      this.#past = [...this.#past.slice(0, -1), { policy: last.policy, world: last.world, label }];
    } else {
      this.#past = [...this.#past, { policy: this.#policy, world: this.#world, label }];
    }
    this.#coalesceKey = coalesce;
    this.#future = [];
    this.#policy = policy;
    this.#world = world;
  }
}
