/**
 * The history worker's messages (docs/dev/history-page.md, "The page"). The page sends `open`
 * once (and again on Retry); the worker answers with the map's input as soon as it is laid out,
 * then the headline's figures for every day of the ruler. Panel requests carry the project's
 * things from its bucket, read on the page.
 */
import type { LotLooks, TimelineUpdate } from '$lib/map/types';
import type { Day, DayText } from './days';
import type { PanelThing } from './file';
import type { PanelView } from './panel';

/** What Find an address searches, and where a project's panel is. */
export interface ProjectEntry {
  id: string;
  name: string;
  bucket: number;
  /** Its first placed lot's label point, where Find an address takes the map; null: none. */
  at: [number, number] | null;
  /** The year of its first recorded day, which tells apart projects of one address; null: none. */
  year: number | null;
  /**
   * Set only where another project has the same name and year: its homes ("24 homes"), else its
   * first permit or case number, so the two read apart.
   */
  detail: string | null;
}

export type ToWorker =
  | { type: 'open'; key: string }
  | { type: 'panel'; id: number; project: string; things: PanelThing[]; day: Day };

export type FromWorker =
  | {
      type: 'feed';
      update: TimelineUpdate;
      looks: LotLooks;
      hideLots: string[];
      /** A map pick's slot id to its project id (`HistoryFeed.slotOf`). */
      slotOf: Map<string, string>;
      projects: ProjectEntry[];
      recordDate: DayText;
      rulerStart: DayText;
      /** The dataset the file's shapes come from: the map's manifest is read for it (R80). */
      datasetVersion: string;
    }
  | {
      type: 'headline';
      /** The ruler's first day: row 0. */
      start: Day;
      /** Four per day from `start`: completed, removed, under way, stalled (`Headline.at`). */
      values: Int32Array;
    }
  | { type: 'failed'; message: string }
  | { type: 'panel'; id: number; view: PanelView | null };
