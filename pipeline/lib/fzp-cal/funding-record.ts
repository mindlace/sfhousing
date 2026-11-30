/**
 * K1's new FundingRecord fields, computed from the affordable records, the rounds file and the
 * funding file's roster. Today's fields are still written by the code that writes them today.
 */
import { MONTH_DAYS } from '../../../src/lib/timelapse/time';
import type { Day, FundingRecord, Provenance } from '../../../src/lib/timelapse/types';
import { rosterSums, type FundingFile } from '../../enrichment/funding-schema';
import type { RoundsFile } from '../../enrichment/rounds-schema';
import { isoOf } from '../../project-records/parse';
import { CTCAC_PROJECTS_LABEL, CTCAC_PROJECTS_URL } from '../../sources/ctcac';
import { quantile } from '../building-records';
import type { AffordableRecord } from '../affordable-records/types';
import { AWARDS_FROM_YEAR, bondAwards, fixtureProvenance } from './affordable-fit';
import { datasf } from './provenance';
import { CLOSING_POOL } from './rounds';
import { CalibrationError } from './types';

export type FundingRecordFields = Required<
  Pick<
    FundingRecord,
    | 'awardedHomesPerYear'
    | 'awardedHomesThreeYearRange'
    | 'firstTryShare'
    | 'ownShare'
    | 'stateMoneyShare'
    | 'pipelineHomes'
    | 'monthsSiteToConstruction'
  >
> & { provenance: Provenance[] };

const SOURCES = [datasf('mohcdPipeline'), { label: CTCAC_PROJECTS_LABEL, url: CTCAC_PROJECTS_URL }];
const STATE_CREDITS = 'state-tax-credits';

const yearOf = (d: Day): number => new Date(d * 86_400_000).getUTCFullYear();

/** The State's housing money: an award of any State programme but the State's tax credits, an other: one included. */
function stateProgrammes(rounds: RoundsFile): Set<string> {
  return new Set(
    rounds.programmes
      .map((p) => p.id)
      .filter((id) => id.startsWith('state-') && id !== STATE_CREDITS)
  );
}

export function fundingRecordFields(
  records: AffordableRecord[],
  rounds: RoundsFile,
  funding: FundingFile,
  ctx: { asOf: Day; fixture: boolean }
): FundingRecordFields {
  const prov = (p: Provenance): Provenance => (ctx.fixture ? fixtureProvenance(p) : p);
  const last = yearOf(ctx.asOf);
  const span: number[] = [];
  for (let y = AWARDS_FROM_YEAR; y <= last; y++) span.push(y);
  if (span.length < 3) {
    throw new CalibrationError('funding record: the award window needs at least three years');
  }
  const window: [string, string] = [`${AWARDS_FROM_YEAR}-01-01`, isoOf(ctx.asOf)];
  const awards = bondAwards(records, ctx.asOf);

  // awardedHomesPerYear and its three-year range, in homes a year, as ctcac's federalFigures makes them.
  const byYear: Record<number, number> = {};
  for (const y of span) byYear[y] = 0;
  for (const a of awards) byYear[a.year] += a.record.homes;
  const homes = span.reduce((s, y) => s + byYear[y], 0);
  const means: number[] = [];
  for (let i = 0; i + 2 < span.length; i++) {
    means.push((byYear[span[i]] + byYear[span[i + 1]] + byYear[span[i + 2]]) / 3);
  }

  const first = awards.filter((a) => a.firstTry).length;
  const own = awards
    .filter((a) => a.record.origin === 'own')
    .reduce((n, a) => n + a.record.homes, 0);
  const state = stateProgrammes(rounds);
  const backed = awards.filter((a) => a.record.cityCapital === true);
  const withState = backed.filter((a) =>
    a.record.applications.some(
      (p) =>
        p.outcome === 'awarded' &&
        p.programme !== CLOSING_POOL &&
        (p.programme.startsWith('other:') || state.has(p.programme))
    )
  ).length;

  // monthsSiteToConstruction: records started in the window, acquired to constructionStart.
  const months = records
    .filter(
      (r) =>
        r.days.acquired !== null &&
        r.days.constructionStart !== null &&
        r.days.constructionStart >= r.days.acquired &&
        yearOf(r.days.constructionStart) >= AWARDS_FROM_YEAR &&
        yearOf(r.days.constructionStart) <= last
    )
    .map((r) => (r.days.constructionStart! - r.days.acquired!) / MONTH_DAYS)
    .sort((a, b) => a - b);
  if (months.length === 0) {
    throw new CalibrationError(
      'funding record: monthsSiteToConstruction: no record has an acquired day and a construction start in the window'
    );
  }

  const roster = funding.roster;
  const rosterProv = (): Provenance[] => {
    if (roster === undefined) return [];
    const sums = rosterSums(roster);
    return [
      prov({
        tier: roster.tier,
        label: "The City's count of its pre-construction affordable pipeline",
        sources: [{ label: roster.cite.label, url: roster.cite.url }],
        method: roster.method,
        n: sums.developments,
        window: [roster.asOf, roster.asOf]
      })
    ];
  };
  const counted = (label: string, method: string, n: number): Provenance =>
    prov({ tier: 0, label, sources: SOURCES, method, n, window });
  const awardsText = `new buildings' latest awarded ${CLOSING_POOL} application, by the year of the award, ${AWARDS_FROM_YEAR} to ${last}`;

  return {
    awardedHomesPerYear: homes / span.length,
    awardedHomesThreeYearRange: [Math.min(...means), Math.max(...means)],
    firstTryShare: { awarded: awards.length, first },
    ownShare: { homes: awards.reduce((n, a) => n + a.record.homes, 0), own },
    stateMoneyShare: { awards: backed.length, withState },
    pipelineHomes:
      roster === undefined ? [] : [{ homes: rosterSums(roster).homes, asOf: roster.asOf }],
    monthsSiteToConstruction: {
      low: quantile(months, 0.1),
      high: quantile(months, 0.9)
    },
    provenance: [
      counted(
        'Affordable records: homes with a bond and credit award a year',
        `homes of ${awardsText}, over the ${span.length} years`,
        awards.length
      ),
      counted(
        'Affordable records: lowest and highest three-year mean of homes awarded a year',
        `${awardsText}; the lowest and highest mean of any three consecutive years`,
        awards.length
      ),
      counted(
        'Affordable records: share of awards won on the first application',
        `awards of ${awardsText} whose earliest decided bond application was awarded`,
        awards.length
      ),
      counted(
        'Affordable records: homes awarded to own-origin projects',
        `homes of ${awardsText} whose record's origin is own`,
        awards.length
      ),
      counted(
        'Affordable records: City-backed awards holding State housing money',
        `awards of ${awardsText} whose record lists City capital, with an awarded application to a State programme other than ${STATE_CREDITS}, an other: one included`,
        backed.length
      ),
      ...rosterProv(),
      counted(
        'Affordable records: months from acquisition to construction start',
        `tenth and ninetieth percentile of months from acquired to constructionStart, for records started ${AWARDS_FROM_YEAR} to ${last}`,
        months.length
      )
    ]
  };
}
