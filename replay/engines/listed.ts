import type { Engine } from '../lib/form';

/** What an engine reads of what it is given. */
export interface Reads {
  /** Of the start state: nothing, the day it is of, or the city in it. */
  start: 'nothing' | 'day' | 'city';
  /** What of the market, in plain words; null for none of it. */
  market: string | null;
}

export interface ListedEngine extends Engine {
  reads: Reads;
  /** Set by an engine whose history is of the record's own years whatever the start's day. */
  ownYearsOnly?: boolean;
}

/** A dataset asked for by name, for the engine that reads one. */
export interface AskedData {
  /** The folder of a built dataset. */
  dir?: string;
  /** A published version. */
  version?: string;
}
