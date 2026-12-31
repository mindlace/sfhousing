/** Small helpers that the files of the sizes share. */
import { FLAGS, type Flag } from './form';

export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** The year of a day, or of a year alone. */
export const yearIn = (day: string): number => Number(day.slice(0, 4));
/** Flags in the order of the form, each once. */
export const inOrder = (flags: Flag[]): Flag[] => FLAGS.filter((f) => flags.includes(f));
