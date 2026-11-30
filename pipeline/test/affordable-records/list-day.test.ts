import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOHCD_PROGRAM, baselineFunding } from '../../lib/fzp-cal/funding';
import { waitingSnapshot } from '../../lib/fzp-cal/ctcac';
import { calibrate } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { readLock } from '../../lib/lock';
import { isoOf } from '../../project-records/parse';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { AS_OF, fundingFile, miniCalInput } from '../fzp-cal/mini-cal-input';
import { listDay } from '../../lib/affordable-records/list-day';
import { cityListDay } from '../../lib/affordable-records/read';
import type { Lock, LockEntry } from '../../lib/lock';

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

const entry = (o: Partial<LockEntry> = {}): LockEntry => ({
  id: 'datasf-mohcd-pipeline',
  files: [],
  retrievedAt: '2026-11-30T05:01:36.421Z',
  upstreamVersion: 'Thu, 21 May 2026 20:57:40 GMT',
  rowCount: 0,
  license: 'PDDL',
  homepage: 'https://data.sf.gov',
  ...o
});

describe('listDay', () => {
  it('is the UTC day of an upstreamVersion that is a date', () => {
    expect(listDay(entry())).toBe(day('2026-05-21'));
    // Late in the day in GMT is still that UTC day.
    expect(listDay(entry({ upstreamVersion: 'Fri, 22 May 2026 23:59:59 GMT' }))).toBe(
      day('2026-05-22')
    );
  });

  it('is the retrieval day where upstreamVersion is not a date', () => {
    expect(listDay(entry({ upstreamVersion: 'fixture' }))).toBe(day('2026-11-30'));
    expect(listDay(entry({ upstreamVersion: 'unknown' }))).toBe(day('2026-11-30'));
    expect(listDay(entry({ upstreamVersion: '"abc123-4"' }))).toBe(day('2026-11-30'));
  });

  it('fails naming the entry when neither reads as a date', () => {
    expect(() => listDay(entry({ upstreamVersion: 'fixture', retrievedAt: 'soon' }))).toThrow(
      /datasf-mohcd-pipeline/
    );
  });
});

describe('cityListDay', () => {
  it('is the earlier of the two City lists’ days', () => {
    const lock: Lock = {
      sources: [
        entry(),
        entry({ id: 'datasf-mohcd-portfolio', upstreamVersion: 'Wed, 20 May 2026 10:00:00 GMT' })
      ]
    };
    expect(cityListDay(lock)).toBe(day('2026-05-20'));
  });

  it('fails naming the list the lock lacks', () => {
    expect(() => cityListDay({ sources: [entry()] })).toThrow(/datasf-mohcd-portfolio/);
  });
});

describe('the City list day replaces the pinned 2023 date', () => {
  const lock = readLock(join(import.meta.dirname, '../fixtures/mini/sources.lock.json'));
  const miniDay = isoOf(listDay(lock.sources.find((e) => e.id === 'datasf-mohcd-pipeline')!));

  it('is the mini lock day', () => {
    expect(miniDay).toBe('2026-10-10');
  });

  it('is the waiting snapshot asOf and the income mix provenance window', () => {
    expect(
      waitingSnapshot(
        [
          {
            project_status: 'Pre-Construction',
            project_type: 'New Construction',
            general_housing_program: MOHCD_PROGRAM,
            total_project_units: '40'
          }
        ],
        '2026-01-02'
      ).asOf
    ).toBe('2026-01-02');
    const prov = baselineFunding(fundingFile, MOHCD_RAW, AS_OF, FIXTURE_CAL, {}, '2026-01-02')
      .baselineFunding.provenance;
    expect(prov.some((p) => p.window?.[0] === '2026-01-02' && p.window?.[1] === '2026-01-02')).toBe(
      true
    );
  });

  it('is carried by calibrate on the mini input', async () => {
    const input = miniCalInput();
    expect(input.mohcdDay).toBe(miniDay);
    const out = await calibrate(input, FIXTURE_CAL);
    expect(out.json).toContain(`["${miniDay}","${miniDay}"]`);
    expect(out.json).not.toContain('2023-09-30');
  });

  // Only code pins a list day: .ts files are scanned, while transcribed data (a report's printed
  // period end, say 2023-09-30 for CY2023 Q1-3) is not.
  it('leaves no .ts file under pipeline/ holding 2023-09-30', () => {
    const root = join(import.meta.dirname, '../..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (['out', 'node_modules', 'test', 'raw', 'cache'].includes(name)) continue;
        const f = join(dir, name);
        if (statSync(f).isDirectory()) walk(f);
        else if (/\.ts$/.test(name) && readFileSync(f, 'utf8').includes('2023-09-30')) hits.push(f);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
