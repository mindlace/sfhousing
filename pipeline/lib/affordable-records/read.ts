/**
 * D1's raw inputs for the projects step: the City's two lists from the lock, and the State's
 * workbook extract and the three transcriptions from an enrichment directory (the one holding
 * multiphase.json). Also the spent amounts mergeAffordable takes beside the records.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import {
  PART_PREFIX,
  PROJECT_NONE,
  parseAffordableLinks
} from '../../enrichment/affordable-links-schema';
import { parseMohcdReports, type MohcdReportEntry } from '../../enrichment/mohcd-reports-schema';
import type { MultiphaseFile } from '../../enrichment/schema';
import { BuildError } from '../build-error';
import type { Day } from '../../../src/lib/timelapse/types';
import type { Lock } from '../lock';
import { readRows } from '../raw-rows';
import { mohcdSourceId } from './build';
import { PIPELINE_SOURCE, PORTFOLIO_SOURCE } from './city-lists';
import { listDay } from './list-day';
import type { AffordableRaw, AffordableRecord } from './types';

/** The live and the mini fixture's enrichment directories, absolute. */
export const AFFORDABLE_ENRICHMENT: { live: string; fixture: string } = {
  live: resolve(import.meta.dirname, '../../enrichment'),
  fixture: resolve(import.meta.dirname, '../../test/fixtures/mini/enrichment')
};

/**
 * ctx.fixture: resolve(dirname(multiphasePath)) === AFFORDABLE_ENRICHMENT.fixture, so a relative
 * path and an absolute one agree.
 */
export function isFixtureEnrichment(multiphasePath: string): boolean {
  return resolve(dirname(multiphasePath)) === AFFORDABLE_ENRICHMENT.fixture;
}

/** The record ids a `project:none` link sets apart from the projects on their lot (R1). */
export function linkedToNoneOf(links: unknown): Set<string> {
  const file = parseAffordableLinks(links, 'affordable-links.json');
  return new Set(file.links.filter((l) => l.b === PROJECT_NONE).map((l) => l.a));
}

/** By record id, the larger filing a `part:` link says the record is one building of (R1). */
export function partOfLinks(links: unknown): Map<string, string> {
  const file = parseAffordableLinks(links, 'affordable-links.json');
  return new Map(
    file.links
      .filter((l) => l.b.startsWith(PART_PREFIX))
      .map((l) => [l.a, l.b.slice(PART_PREFIX.length)])
  );
}

/** The record ids the phases marked separate in multiphase.json cite (`separateRef.id`). */
export function separateRecordsOf(f: MultiphaseFile): Set<string> {
  const ids = new Set<string>();
  for (const e of f.projects) {
    for (const ph of e.phases) {
      if (ph.status === 'separate' && ph.separateRef) ids.add(ph.separateRef.id);
    }
  }
  return ids;
}

const MOHCD_DATASET = 'mohcd-reports';

/**
 * By record id, the drawn or disbursed column of its latest own mohcd-reports.json entry: each
 * source names its entry (`mohcdSourceId`), never only its page.
 */
export function spentByRecord(
  records: readonly AffordableRecord[],
  mohcdReports: unknown
): Map<string, number | null> {
  const file = parseMohcdReports(mohcdReports, 'mohcd-reports.json');
  const period = new Map(file.reports.map((r) => [r.id, r.period]));
  const entries = new Map(file.entries.map((e) => [mohcdSourceId(e), e]));
  const out = new Map<string, number | null>();
  for (const r of records) {
    const mine = r.sources
      .filter((s) => s.dataset === MOHCD_DATASET)
      .map((s) => entries.get(s.id))
      .filter((e): e is MohcdReportEntry => e !== undefined)
      .sort((x, y) => {
        const a = period.get(x.report)!;
        const b = period.get(y.report)!;
        return a.to.localeCompare(b.to) || a.from.localeCompare(b.from) || x.page - y.page;
      });
    out.set(r.id, mine.at(-1)?.spent ?? null);
  }
  return out;
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    throw new BuildError(`${path}: ${(e as Error).message}`);
  }
}

function readJson(path: string): unknown {
  const text = readText(path);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new BuildError(`${path}: ${(e as Error).message}`);
  }
}

function lockEntry(lock: Lock, id: string) {
  const e = lock.sources.find((s) => s.id === id);
  if (!e) {
    throw new BuildError(
      `lock has no entry for ${id}: run npm run pipeline -- fetch to lock the City's lists`
    );
  }
  return e;
}

/** BuildCtx.listDay: the earlier of the two City lists' `listDay`. */
export function cityListDay(lock: Lock): Day {
  return Math.min(
    listDay(lockEntry(lock, PIPELINE_SOURCE)),
    listDay(lockEntry(lock, PORTFOLIO_SOURCE))
  );
}

/** A lock without either list is a BuildError naming the fetch to run. */
export function readAffordableRaw(o: {
  lock: Lock;
  rawDir: string;
  byName: boolean;
  enrichmentDir: string;
  projects: InFlightProject[];
}): AffordableRaw {
  for (const id of [PIPELINE_SOURCE, PORTFOLIO_SOURCE]) lockEntry(o.lock, id);
  return {
    cityPipeline: readRows(o.lock, o.rawDir, o.byName, PIPELINE_SOURCE),
    cityPortfolio: readRows(o.lock, o.rawDir, o.byName, PORTFOLIO_SOURCE),
    stateWorkbook: readText(join(o.enrichmentDir, 'ctcac-sf-awards.csv')),
    mohcdReports: readJson(join(o.enrichmentDir, 'mohcd-reports.json')),
    staffReports: readJson(join(o.enrichmentDir, 'staff-reports.json')),
    links: readJson(join(o.enrichmentDir, 'affordable-links.json')),
    // R1 (ruling closing-13): the rounds file beside the transcriptions; the builder reads the
    // San Francisco rows of its bond and credit rounds and nothing else of it.
    ...(existsSync(join(o.enrichmentDir, 'rounds.json'))
      ? { stateRounds: readJson(join(o.enrichmentDir, 'rounds.json')) }
      : {}),
    projects: o.projects
  };
}
