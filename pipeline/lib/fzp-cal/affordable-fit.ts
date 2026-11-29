import type { AffordableModel, Day } from '../../../src/lib/timelapse/types';
import type { RoundsFile } from '../../enrichment/rounds-schema';
import type { AffordableRecord } from '../affordable-records/types';
import type { Spell } from './types';

export function fitAffordable(
  _records: AffordableRecord[],
  _spells: Spell[],
  _rounds: RoundsFile,
  _ctx: { asOf: Day; fixture: boolean }
): AffordableModel {
  throw new Error('not implemented: fitAffordable');
}
