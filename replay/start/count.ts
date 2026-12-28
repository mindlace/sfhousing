import type { RollRow } from '../lots/facts';

/**
 * The homes a roll row counts.
 *
 * Every dwelling unit and congregate residence must have at least one room of 120 sq ft of
 * superficial floor area (San Francisco Housing Code, section 503(b):
 * https://media.api.sf.gov/documents/2025_SFHC.pdf). A row of several homes whose floor area gives
 * each less than that counts no homes: they are unknown. The floor area of a roll is gross, so the
 * limit is far below what a real building of that many homes holds. Either number may be the wrong
 * one; the floor area stays as the roll has it, and the homes, which we would build on, do not.
 */

const LEAST_SQFT_A_HOME = 120;

export function moreThanTheFloorHolds(row: RollRow): boolean {
  const floor = row.floorAreaSqft ?? 0;
  return row.homes > 1 && floor > 0 && floor < row.homes * LEAST_SQFT_A_HOME;
}

export const homesOnRow = (row: RollRow): number | null =>
  moreThanTheFloorHolds(row) ? null : row.homes;
