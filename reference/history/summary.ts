import type { DerivedItem } from '../lib/claim';

/** What the projects step reads of one thing: its thing item and its event and figure items. */
export interface ThingSummary {
  thing: DerivedItem;
  events: DerivedItem[];
  figures: DerivedItem[];
}
