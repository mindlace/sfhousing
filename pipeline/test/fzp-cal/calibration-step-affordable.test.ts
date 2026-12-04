// The calibration step's affordable inputs: the rounds file, the CTCAC text and the accepted cases,
// and R1's raw sources read into the calibration.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import { parseRoundsFile } from '../../enrichment/rounds-schema';
import { PORTFOLIO_SOURCE } from '../../lib/affordable-records/city-lists';
import { AFFORDABLE_ENRICHMENT } from '../../lib/affordable-records/read';
import { BuildError } from '../../lib/build-error';
import { openDuck } from '../../lib/duck';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { ACCEPTED, ROUNDS_JSON } from '../../lib/fzp-cal/rounds';
import { readLock } from '../../lib/lock';
import { CTCAC_AWARDS_CSV } from '../../sources/ctcac';
import {
  CALIBRATION_JSON,
  FIXTURE_CTCAC_CSV,
  affordableRawFor,
  readRoundsInput,
  writeCalibration
} from '../../steps/calibration';
import { fixture } from '../../steps/fixture';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { deriveProjects } from '../../project-records/derive';
import { miniAffordableRaw } from '../fixtures/mini/affordable-raw';
import { MINI_ASOF, miniProjectInput } from '../fixtures/mini/projects-raw';
import { PROJECTS_JSON } from '../../steps/projects';

const REPO = join(import.meta.dirname, '../../..');
const MINI = join(REPO, 'pipeline/test/fixtures/mini');
/** The mini fixture's lock, raw pages and funding file, as `build` passes them. */
const sources = {
  lock: readLock(join(MINI, 'sources.lock.json')),
  rawDir: join(MINI, 'raw'),
  byName: true,
  fundingPath: join(MINI, 'enrichment/funding.json')
};

const parsed = (path: string) => parseRoundsFile(JSON.parse(readFileSync(path, 'utf8')), path);

describe('readRoundsInput', () => {
  it('fixture: the fixture rounds, its CTCAC text and its accepted cases', () => {
    const r = readRoundsInput('fixture');
    expect(r.file).toEqual(parsed(ROUNDS_JSON.fixture));
    expect(r.ctcac).toBe(readFileSync(FIXTURE_CTCAC_CSV, 'utf8'));
    expect(r.accepted).toBe(ACCEPTED.fixture);
  });

  it('live: the live rounds, the committed CTCAC text and the live accepted cases', () => {
    const r = readRoundsInput('live');
    expect(r.file).toEqual(parsed(ROUNDS_JSON.live));
    expect(r.ctcac).toBe(readFileSync(CTCAC_AWARDS_CSV, 'utf8'));
    expect(r.accepted).toBe(ACCEPTED.live);
  });

  it('the fixture CTCAC path is the mini enrichment csv', () => {
    expect(FIXTURE_CTCAC_CSV).toMatch(/fixtures\/mini\/enrichment\/ctcac-sf-awards\.csv$/);
  });

  it('a JSON syntax error is a BuildError naming the path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rounds-'));
    const bad = join(dir, 'rounds.json');
    writeFileSync(bad, '{ nope');
    const saved = ROUNDS_JSON.fixture;
    ROUNDS_JSON.fixture = bad;
    try {
      expect(() => readRoundsInput('fixture')).toThrow(BuildError);
      expect(() => readRoundsInput('fixture')).toThrow(bad);
    } finally {
      ROUNDS_JSON.fixture = saved;
    }
  });
});

describe('affordableRawFor', () => {
  const project = (id: string) => ({ id }) as InFlightProject;

  it("passes on the projects less those whose id starts 'AFF:'", () => {
    const raw = affordableRawFor({
      ...sources,
      kind: 'fixture',
      projects: [project('AFF:F-1'), project('PRJ:1')]
    });
    expect(raw.projects.map((p) => p.id)).toEqual(['PRJ:1']);
  });

  it("reads the transcriptions of its kind: the fixture's CTCAC text is the fixture's", () => {
    const raw = affordableRawFor({ ...sources, kind: 'fixture', projects: [] });
    expect(raw.stateWorkbook).toBe(
      readFileSync(join(AFFORDABLE_ENRICHMENT.fixture, 'ctcac-sf-awards.csv'), 'utf8')
    );
    expect(raw.stateWorkbook).toBe(readRoundsInput('fixture').ctcac);
  });
});

describe('writeCalibration with the affordable sources', () => {
  it("rejects a lock missing a City list with R1's BuildError naming it", async () => {
    const lock = {
      ...sources.lock,
      sources: sources.lock.sources.filter((s) => s.id !== PORTFOLIO_SOURCE)
    };
    const tmp = mkdtempSync(join(tmpdir(), 'sfh-cal-aff-lock-'));
    const src = join(REPO, 'e2e/fixtures/data/fixture-0', PROJECTS_JSON);
    mkdirSync(dirname(join(tmp, PROJECTS_JSON)), { recursive: true });
    copyFileSync(src, join(tmp, PROJECTS_JSON));
    const db = await openDuck();
    let err: unknown;
    try {
      err = await writeCalibration({
        db,
        outDir: tmp,
        derivedDir: tmp,
        datasetVersion: 'fixture-0',
        asOf: 0,
        cal: FIXTURE_CAL,
        counts: {},
        ...sources,
        lock
      }).then(
        () => null,
        (e: unknown) => e
      );
    } finally {
      db.close();
    }
    expect(err).toBeInstanceOf(BuildError);
    expect((err as Error).message).toBe(
      `lock has no entry for ${PORTFOLIO_SOURCE}: run npm run pipeline -- fetch to lock the City's lists`
    );
  });

  describe('on the mini sources', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'sfh-cal-aff-out-'));
    const derivedRoot = mkdtempSync(join(tmpdir(), 'sfh-cal-aff-derived-'));
    let code: number;
    beforeAll(async () => {
      code = await fixture({ outDir, skipTiles: true, derivedRoot });
    });

    it('writes calibration.json with affordable and rounds', () => {
      expect(code).toBe(0);
      const cal = JSON.parse(readFileSync(join(outDir, CALIBRATION_JSON), 'utf8'));
      expect(cal).toHaveProperty('affordable');
      expect(cal).toHaveProperty('rounds');
    });

    it('writes a whole affordable: the day lists not empty, call.minHomes the call site record homes', () => {
      const cal = JSON.parse(readFileSync(join(outDir, CALIBRATION_JSON), 'utf8'));
      expect(cal.affordable.closingDays.days.length).toBeGreaterThan(0);
      expect(cal.affordable.phaseGap.days.length).toBeGreaterThan(0);
      // The records the fixture build reads, and the record its rounds file's call site names.
      const derived = deriveProjects(miniProjectInput());
      const { records } = buildAffordableRecords(miniAffordableRaw(derived.file.projects), {
        asOf: MINI_ASOF,
        listDay: MINI_ASOF,
        fixture: true
      });
      const site = readRoundsInput('fixture').file.cityCalls[0].sites[0];
      const homes = records.find((r) => r.id === site.record)?.homes;
      expect(homes).toBeGreaterThan(0);
      expect(cal.affordable.call.minHomes).toBe(homes);
      // call.homes: the homes of the fixture's call records, each once, ascending.
      const named = new Set(
        readRoundsInput('fixture').file.cityCalls.flatMap((c) => c.sites.map((s) => s.record))
      );
      const callHomes = records
        .filter((r) => named.has(r.id))
        .map((r) => r.homes)
        .sort((a, b) => a - b);
      expect(callHomes.length).toBeGreaterThan(0);
      expect(cal.affordable.call.homes).toEqual(callHomes);
    });
  });
});
