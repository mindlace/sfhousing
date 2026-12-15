import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLock, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import {
  BUILD_LOCK_PATH,
  locate,
  measureOf,
  parseCatalogue,
  readCatalogue,
  readReferenceLock,
  type IdsFetch,
  type SocrataFetch,
  type SourceSpec
} from './catalogue';

const repoRoot = resolve(__dirname, '../..');
const entry = (id: string): LockEntry => ({
  id,
  files: [],
  retrievedAt: '2026-12-01T00:00:00.000Z',
  upstreamVersion: 'v',
  rowCount: 0,
  license: 'l',
  homepage: 'h'
});
const buildLock: Lock = { sources: [entry('datasf-permits-newcon'), entry('datasf-parcels')] };
const m = { default: 'permit-desk' };
const newcon: SourceSpec = {
  id: 'datasf-permits-newcon',
  label: 'N',
  held: 'build',
  measure: { default: 'permit-desk' }
};
const inspections: SourceSpec = {
  id: 'datasf-inspections',
  label: 'I',
  held: 'reference',
  measure: { default: 'permit-desk' },
  license: 'PDDL',
  homepage: 'https://example.org',
  fetch: { type: 'socrata', domain: 'd', dataset: 'x', select: 'a' }
};

describe('catalogue', () => {
  it('reads the committed catalogue against the build lock', () => {
    const cat = readCatalogue(repoRoot, readLock(join(repoRoot, BUILD_LOCK_PATH)));
    expect(
      cat.sources
        .filter((s) => s.held === 'build')
        .map((s) => s.id)
        .sort()
    ).toEqual([
      'datasf-dev-pipeline',
      'datasf-housing-production',
      'datasf-parcel-attrs',
      'datasf-parcels',
      'datasf-permits-named',
      'datasf-permits-newcon',
      'datasf-planning-projects',
      'datasf-planning-records',
      'datasf-planning-review',
      'datasf-unit-completions'
    ]);
  });

  it('lists every problem at once', () => {
    expect(() =>
      parseCatalogue(
        {
          sources: [
            { id: 'a', label: 'A', held: 'reference', measure: { default: 'permit-desk' } },
            { id: 'datasf-parcels', label: 'P', held: 'reference', measure: { default: 'x' } }
          ]
        },
        buildLock
      )
    ).toThrow(/a: .*fetch[\s\S]*datasf-parcels: .*build lock[\s\S]*measure/);
  });

  it('refuses duplicates, unlocked build sources and fields a kind may not carry', () => {
    const bad = (s: object[]) => () => parseCatalogue({ sources: s }, buildLock);
    const hand = { id: 'b', label: 'B', held: 'hand', path: 'p', measure: m };
    expect(bad([hand, hand])).toThrow(/duplicate id b/);
    expect(bad([{ id: 'nope', label: 'N', held: 'build', measure: m }])).toThrow(
      /nope: .*build lock/
    );
    expect(
      bad([{ id: 'datasf-parcels', label: 'P', held: 'build', measure: m, path: 'x' }])
    ).toThrow(/datasf-parcels: .*path/);
    expect(bad([{ id: 'h', label: 'H', held: 'hand', measure: m }])).toThrow(/h: .*path/);
    expect(
      bad([
        { ...hand, id: 'e', measure: { default: 'permit-desk', byEvent: { nope: 'permit-desk' } } }
      ])
    ).toThrow(/e: .*event/);
    expect(() => parseCatalogue({ nothing: 1 }, buildLock)).toThrow(/sources/);
  });

  it('refuses a fetch file name that is not a plain file name', () => {
    const withName = (name: string) => () =>
      parseCatalogue(
        {
          sources: [
            {
              ...inspections,
              fetch: { type: 'files', files: [{ name, url: 'https://example.org/a' }] }
            }
          ]
        },
        buildLock
      );
    for (const name of ['', '../x.csv', 'a/b.csv', 'a\\b.csv', '..', '.hidden', 'a b.csv']) {
      expect(withName(name), name).toThrow(/datasf-inspections: .*name/);
    }
    expect(withName('acs-2019_b.csv')).not.toThrow();
  });

  it('accepts a valid mixed catalogue', () => {
    const cat = parseCatalogue(
      {
        sources: [
          { id: 'datasf-parcels', label: 'P', held: 'build', measure: m },
          inspections,
          {
            id: 'h',
            label: 'H',
            held: 'hand',
            path: 'reference/hand/h.json',
            claims: false,
            measure: m
          }
        ]
      },
      buildLock
    );
    expect(cat.sources.map((s) => s.id)).toEqual(['datasf-parcels', 'datasf-inspections', 'h']);
  });

  it('accepts feeds only on a build-held source that makes no claims', () => {
    const lots = {
      id: 'datasf-parcels',
      label: 'P',
      held: 'build',
      claims: false,
      feeds: 'lots',
      measure: m
    };
    const cat = parseCatalogue({ sources: [lots] }, buildLock);
    expect(cat.sources[0].feeds).toBe('lots');
    const bad = (s: object) => () => parseCatalogue({ sources: [s] }, buildLock);
    expect(bad({ ...lots, claims: undefined })).toThrow(/datasf-parcels: .*feeds/);
    expect(bad({ ...lots, claims: true })).toThrow(/datasf-parcels: .*feeds/);
    expect(bad({ ...lots, feeds: 'roads' })).toThrow(/datasf-parcels: .*feeds/);
    expect(
      bad({
        id: 'h',
        label: 'H',
        held: 'hand',
        path: 'p',
        claims: false,
        feeds: 'lots',
        measure: m
      })
    ).toThrow(/h: .*feeds/);
    expect(bad({ ...inspections, claims: false, feeds: 'lots' })).toThrow(
      /datasf-inspections: .*feeds/
    );
  });

  it('accepts a socrata-ids fetch and refuses one with no column', () => {
    const ids = {
      ...inspections,
      id: 'datasf-permits-cited',
      fetch: {
        type: 'socrata-ids',
        domain: 'data.sf.gov',
        dataset: 'i98e-djp9',
        select: 'permit_number,description',
        column: 'permit_number'
      }
    };
    const cat = parseCatalogue({ sources: [ids] }, buildLock);
    expect(cat.sources[0].fetch).toMatchObject({ type: 'socrata-ids', column: 'permit_number' });
    const bad = (fetch: object) => () =>
      parseCatalogue({ sources: [{ ...ids, fetch: { ...ids.fetch, ...fetch } }] }, buildLock);
    expect(bad({ column: undefined })).toThrow(/datasf-permits-cited: fetch\.column is required/);
    expect(bad({ column: "permit_number') or (1" })).toThrow(/datasf-permits-cited: .*column/);
    expect(bad({ select: undefined })).toThrow(/datasf-permits-cited: fetch\.select is required/);
  });

  it('selects no column that names a person', () => {
    const cat = readCatalogue(repoRoot, readLock(join(repoRoot, BUILD_LOCK_PATH)));
    const selects = cat.sources.flatMap((s) =>
      s.fetch && 'select' in s.fetch ? [[s.id, s.fetch.select] as const] : []
    );
    expect(selects.map(([id]) => id)).toContain('datasf-permits-cited');
    const person =
      /applicant|owner|contact|contractor|inspector|taken_by|changed_by|cancelled_by|phone|email/;
    for (const [id, select] of selects) {
      expect(
        select.split(',').filter((c) => person.test(c)),
        id
      ).toEqual([]);
    }
  });

  it('takes the measure for an event, else the default', () => {
    const spec = { default: 'permit-desk', byEvent: { entitled: 'planning-cases' } } as const;
    expect(measureOf(spec, 'entitled')).toBe('planning-cases');
    expect(measureOf(spec, 'status')).toBe('permit-desk');
  });

  it('finds a source in the lock that holds it, or says how to fetch it', () => {
    expect(locate(newcon, buildLock, { sources: [] }).id).toBe('datasf-permits-newcon');
    expect(() => locate(inspections, buildLock, { sources: [] })).toThrow(
      'npx tsx reference/cli.ts fetch datasf-inspections'
    );
    expect(locate(inspections, buildLock, { sources: [entry('datasf-inspections')] }).id).toBe(
      'datasf-inspections'
    );
  });

  it('reads an absent reference lock as empty, and a present one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ref-cat-'));
    expect(readReferenceLock(dir)).toEqual({ sources: [] });
    mkdirSync(join(dir, 'reference'));
    writeFileSync(
      join(dir, 'reference/sources.lock.json'),
      JSON.stringify({ sources: [entry('z')] })
    );
    expect(readReferenceLock(dir).sources.map((s) => s.id)).toEqual(['z']);
  });
});

describe('the whole-type permit sources', () => {
  it('give the two whole-type sources the columns of the cited extract and their filters', () => {
    const catalogue = readCatalogue(repoRoot, readLock(join(repoRoot, BUILD_LOCK_PATH)));
    const by = (id: string) => catalogue.sources.find((s) => s.id === id)!.fetch as SocrataFetch;
    const cited = (
      catalogue.sources.find((s) => s.id === 'datasf-permits-cited')!.fetch as IdsFetch
    ).select;
    expect(by('datasf-permits-demolition')).toMatchObject({
      type: 'socrata',
      dataset: 'i98e-djp9',
      select: cited,
      where: "permit_type='6'"
    });
    expect(by('datasf-permits-unit-change').where).toBe(
      "permit_type in('3','8') AND existing_units IS NOT NULL AND proposed_units IS NOT NULL AND existing_units != proposed_units"
    );
  });
});
