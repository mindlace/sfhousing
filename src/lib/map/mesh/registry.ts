import { PICK_LOOK_BIT } from './types';

/**
 * Session-scoped lot indices: a lot key (parcelId, or a tile-local key for a feature with none)
 * gets an index the first time anything sees it, from a tile or a write. Indices address the lot
 * state texture; nothing persists them.
 */
export class LotRegistry {
  readonly #index = new Map<string, number>();
  /** Position = index; slot 0 is "no lot". */
  readonly #keys: (string | undefined)[] = [undefined];

  /**
   * @param limit Indices stay below it: a lot picks as its index, and the pick id's look bit
   * (PICK_LOOK_BIT, the default) sits above every lot. Tests pass a small one.
   */
  constructor(readonly limit = PICK_LOOK_BIT) {}

  /** The key's index, assigned on first sight from 1 (0 is "no lot"); never reused. */
  indexOf(key: string): number {
    let i = this.#index.get(key);
    if (i === undefined) {
      i = this.#keys.length;
      if (i >= this.limit) throw new Error(`LotRegistry: more than ${this.limit - 1} lots`);
      this.#keys.push(key);
      this.#index.set(key, i);
    }
    return i;
  }

  peek(key: string): number | undefined {
    return this.#index.get(key);
  }

  keyOf(index: number): string | undefined {
    return this.#keys[index];
  }

  /** Highest assigned index + 1. */
  get size(): number {
    return this.#keys.length;
  }
}
