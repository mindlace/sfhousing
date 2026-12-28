import type { IsoDay } from '../lib/form';
import type { Day } from '../../src/lib/timelapse/time';

const DAY_MS = 86_400_000;

/** A whole day as today's engine counts it: days since 1970. */
export const dayOf = (iso: IsoDay): Day => Date.parse(iso) / DAY_MS;

export const isoOf = (day: Day): IsoDay => new Date(day * DAY_MS).toISOString().slice(0, 10);
