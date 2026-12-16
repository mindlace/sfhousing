import { join } from 'node:path';
import { siteEvents, type SiteReading } from '../history/imagery';
import { readHistoryRules } from '../history/rules';
import { CannotRun } from '../lib/cannot-run';
import { earthWanted } from './earth';
import { buildingsHere, LIST_GROUPS, readingWhen, type ImagerySite } from './files';
import { readingList } from './list';
import { readListInput, readSiteFile, SECOND_FILES, SITE_FILES } from './load';

/** The list from the committed history, the partner's verdicts and the rules. */
export function readList(repoRoot: string, dataDir: string) {
  const { input, delivered, partnerOf } = readListInput(repoRoot, dataDir);
  return {
    rules: input.rules,
    list: readingList(input),
    delivered,
    partnerOf,
    recordDate: input.recordDate
  };
}

/** A site file's readings as the site's events read them; claim ids are `<site>#<index>`. */
export function siteReadingsOf(file: ImagerySite): SiteReading[] {
  return file.readings.map((r, i) => ({
    claim: `${file.site}#${i}`,
    ...readingWhen(r),
    source: r.source,
    ground: r.ground,
    work: r.work,
    buildings: r.buildings
  }));
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * `imagery list [--json]`: one line per site in the order it is read (site, groups, homes,
 * buildings, readings so far, the reasons it goes on to Google Earth), then the group totals and
 * the unplaced; with `--json`, the entries. Reads the repository only.
 */
export function imageryListCommand(o: {
  repoRoot: string;
  dataDir: string;
  json: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const { list, delivered, partnerOf, recordDate: record } = readList(o.repoRoot, o.dataDir);
    if (o.json) {
      o.out(JSON.stringify(list.entries, null, 2));
      return 0;
    }
    const table = readHistoryRules(o.repoRoot).imagery;
    for (const e of list.entries) {
      const file = readSiteFile(join(o.repoRoot, SITE_FILES), e.site);
      const readings = file?.readings ?? [];
      let reasons: string[] = [];
      if (file && readings.length > 0) {
        reasons = earthWanted({
          site: file,
          events: siteEvents(siteReadingsOf(file), [], buildingsHere(file), table),
          second: readSiteFile(join(o.repoRoot, SECOND_FILES), e.site),
          partner: partnerOf.get(e.site) ?? [],
          delivered,
          seesWork: table.seesWork
        });
      }
      o.out(
        `${e.site}  ${e.groups.join(',')}  homes ${e.homes}` +
          `  buildings ${e.buildings.join(',') || '-'}  readings ${readings.length}` +
          `  earth ${reasons.join(',') || '-'}`
      );
    }
    o.out(`record date ${record}`);
    o.out(`sites ${list.entries.length}`);
    for (const g of LIST_GROUPS)
      o.out(`${g} ${plural(list.byGroup[g].buildings, 'building')} ${list.byGroup[g].homes} homes`);
    o.out(
      `stall-rule no work began ${plural(list.stall.noWorkBegan.buildings, 'building')}` +
        ` ${list.stall.noWorkBegan.homes} homes`
    );
    o.out(
      `stall-rule begun and quiet ${plural(list.stall.quiet.buildings, 'building')}` +
        ` ${list.stall.quiet.homes} homes`
    );
    o.out(`unplaced ${list.unplaced.length}`);
    for (const u of list.unplaced) o.out(`unplaced ${u.thing} ${u.why}`);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
