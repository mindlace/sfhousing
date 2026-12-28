/** The buildings each lot could have had on the start day, made as the dataset's build makes them. */

import { optionTableOf, type OptionTable } from '../../src/lib/data/option-table';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { scenarioRecordFrom, type ScenarioParcels } from '../../src/lib/data/scenario-codec';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { candidatesOf, pruneOptions } from '../../src/lib/sim/choice/options';
import { BUILDING_FORMS, BUILDING_TYPES, type Option } from '../../src/lib/sim/choice/types';

/** The most homes a building of the table holds: the build writes a larger one as this. */
const MOST_HOMES = 0xffff;

export function optionsOfRow(table: OptionTable, row: number): Option[] {
  const options: Option[] = [];
  for (let at = table.offset[row]; at < table.offset[row + 1]; at++)
    options.push({
      type: BUILDING_TYPES[table.type[at]],
      form: BUILDING_FORMS[table.form[at]],
      stories: table.stories[at],
      homes: table.homes[at],
      plates: table.plates[at]
    });
  return options;
}

/** What the build writes as the land use of a parcel the City has no land-use record of. */
const NO_LAND_USE = 'NONE';

/**
 * `parcels` with the build's flag of a lot that may be built on worked out again on the rows of
 * `changed`: a lot with no land-use record may be when it has homes. The rest is as it is today.
 */
export function withEligible(
  parcels: ScenarioParcels,
  changed: number[],
  records: ReadonlyMap<string, ParcelRecord>
): ScenarioParcels {
  const eligible = parcels.eligible.slice();
  for (const i of changed) {
    const record = records.get(parcels.id[i]);
    if (!record || record.eligible || record.landUse !== NO_LAND_USE) continue;
    if (record.underwater || record.roadLike) continue;
    eligible[i] = parcels.existingUnits[i] > 0 ? 1 : 0;
  }
  return { ...parcels, eligible };
}

/** Today's table with the rows of `changed` made again; a lot with no record keeps its row. */
export function optionsFor(
  changed: number[],
  parcels: ScenarioParcels,
  today: OptionTable,
  records: ReadonlyMap<string, ParcelRecord>
): OptionTable {
  const again = new Set(changed);
  const rows = parcels.id.map((id, i) => {
    const locationValue = today.locationValue[i];
    const record = again.has(i) ? records.get(id) : undefined;
    if (!record) return { options: optionsOfRow(today, i), locationValue };
    const then = scenarioRecordFrom(record, {
      existingUnits: parcels.existingUnits[i],
      existingFloorAreaM2: parcels.existingFloorAreaM2[i],
      existingStories: parcels.existingStories[i],
      eligible: parcels.eligible[i] === 1
    });
    const options = pruneOptions(candidatesOf(then, fnv1a32(then.id))).map((option) => ({
      ...option,
      homes: Math.min(MOST_HOMES, option.homes)
    }));
    return { options, locationValue };
  });
  return optionTableOf(today.datasetVersion, rows, today.idsHash);
}

/**
 * `parcels` with the build's two flags of a lot that can take a building worked out again on the
 * rows of `changed`: it may be built on, has a height limit, and an option within it has more homes
 * than stand there now, whatever the cap on homes.
 */
export function withHostable(
  parcels: ScenarioParcels,
  options: OptionTable,
  changed: number[]
): ScenarioParcels {
  const hostable = parcels.hostable.slice();
  const hostableBase = parcels.hostableBase.slice();
  for (const i of changed) {
    const most = (stories: number): number => {
      let homes = 0;
      for (let at = options.offset[i]; at < options.offset[i + 1]; at++)
        if (options.stories[at] <= stories) homes = Math.max(homes, options.homes[at]);
      return homes;
    };
    const flag = (stories: number) =>
      parcels.eligible[i] === 1 && stories >= 1 && most(stories) > parcels.existingUnits[i] ? 1 : 0;
    hostable[i] = flag(parcels.envelopeStories[i]);
    hostableBase[i] = flag(parcels.baseStories[i]);
  }
  return { ...parcels, hostable, hostableBase };
}
