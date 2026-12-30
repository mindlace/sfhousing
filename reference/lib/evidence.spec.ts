import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claim, permit } from '../group/fixture';
import { writeRepo } from '../group/test-repo';
import { repoRoot } from '../test/fixture';
import { loadInputs } from './build';
import { allClaims, claimsBeforeSpace, SPACE_SOURCES } from './evidence';
import { READERS } from './registry';

const root = mkdtempSync(join(tmpdir(), 'evidence-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('claimsBeforeSpace', () => {
  it('gives every claim but those of the sources of floor area and use', () => {
    const p = permit('201910073782');
    const dataDir = writeRepo(root, [
      claim('datasf-permits-newcon', p, 'filed', { id: 'old-1' }),
      ...SPACE_SOURCES.map((s) => claim(s, p, 'status', { id: `space-${s}` })),
      claim('hcd-apr-table-a2', p, 'issued', { id: 'old-2' })
    ]);
    expect([...claimsBeforeSpace(dataDir)].map((c) => c.id)).toEqual(['old-1', 'old-2']);
    expect([...allClaims(dataDir)]).toHaveLength(2 + SPACE_SOURCES.length);
  });

  it('names only sources of the catalogue', () => {
    const ids = loadInputs(repoRoot).catalogue.sources.map((s) => s.id);
    expect(SPACE_SOURCES).toHaveLength(4);
    expect(SPACE_SOURCES.filter((s) => !ids.includes(s))).toEqual([]);
  });

  // The old questions are shown these. A source added to the readers fails here until it is put
  // in one list or the other; one put in this list changes what those questions are shown.
  it('leaves the old questions these sources and no other', () => {
    const shown = READERS.map((r) => r.id).filter((id) => !SPACE_SOURCES.includes(id));
    expect(shown.sort()).toEqual([
      'census-bps-place-annual',
      'datasf-dev-pipeline',
      'datasf-housing-production',
      'datasf-inspections',
      'datasf-permits-cited',
      'datasf-permits-demolition',
      'datasf-permits-named',
      'datasf-permits-newcon',
      'datasf-permits-unit-change',
      'datasf-planning-projects',
      'datasf-planning-records',
      'datasf-planning-review',
      'datasf-unit-completions',
      'hand-housing-inventory-2025-table2',
      'hand-imagery',
      'hand-outside-permits',
      'hand-partner-checks',
      'hand-site-documents',
      'hcd-apr-table-a',
      'hcd-apr-table-a2'
    ]);
  });

  it('is what every reader of the old questions builds its index from', () => {
    const code = ['group', 'history', 'imagery'].flatMap((folder) =>
      readdirSync(join(repoRoot, 'reference', folder))
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
        .map((f) => ({
          file: `${folder}/${f}`,
          text: readFileSync(join(repoRoot, 'reference', folder, f), 'utf8')
        }))
    );
    const holding = (pattern: RegExp) =>
      code.filter(({ text }) => pattern.test(text)).map(({ file }) => file);
    expect(holding(/buildIndex\(\s*allClaims\(/)).toEqual([]);
    expect(holding(/claimsBeforeSpace\(/)).toEqual([
      // For `known import-refiles` alone, which matches the re-files with what was held before.
      'group/known.ts',
      // `groupIndex`, which the grouping's commands build theirs from: these, then the claims about the
      // permits the space answers add, which no question asked before is shown.
      'group/space-members.ts',
      'history/load.ts',
      'imagery/prepare.ts'
    ]);
    expect(holding(/\bgroupIndex\(/)).toEqual([
      'group/findings.ts',
      'group/judge.ts',
      'group/known.ts',
      'group/run.ts',
      'group/space-members.ts'
    ]);
    // What still reads every claim: `loadAllThings`, the space sources' claims about the permits
    // added to the grouping, the report's two yearly sources by name and `history show`'s lookup by
    // claim id. The outside checks of floor area read the addresses and costs of the records they
    // report, also of permits only the extract of uses holds.
    expect(holding(/allClaims\(/)).toEqual([
      'group/space-members.ts',
      'history/area-check.ts',
      'history/load.ts',
      'history/report.ts',
      'history/show.ts'
    ]);
    // The two loaders over them: the old questions and what the history says of homes without the
    // space sources, the questions of floor area and use with them.
    expect(holding(/\bloadThings\(/)).toEqual([
      'history/ask-structure.ts',
      'history/ask.ts',
      'history/load.ts',
      'history/things.ts'
    ]);
    expect(holding(/\bloadAllThings\(/)).toEqual([
      'group/space-members.ts',
      'history/ask-area.ts',
      'history/ask-space.ts',
      'history/load.ts',
      'history/space-fixture.ts',
      // The history lays floor area and use over what it resolves without them.
      'history/things.ts'
    ]);
  });
});
