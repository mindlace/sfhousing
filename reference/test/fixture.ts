import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LockEntry } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { loadInputs } from '../lib/build';
import type { SourceSpec } from '../lib/catalogue';
import type { ReadContext, ReadInput, Scope } from '../lib/reader';

export const repoRoot: string = resolve(import.meta.dirname, '../..');

const RETRIEVED_DAY = '2026-12-04';
const temps: string[] = [];
process.on('exit', () => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function tempRaw(): string {
  const dir = mkdtempSync(join(tmpdir(), 'reference-fixture-'));
  temps.push(dir);
  return dir;
}

function specOf(id: string): SourceSpec {
  const spec = loadInputs(repoRoot).catalogue.sources.find((s) => s.id === id);
  if (!spec) throw new Error(`fixture: ${id} is not in the catalogue`);
  return spec;
}

function contextOf(spec: SourceSpec): ReadContext {
  return {
    source: spec.id,
    retrievedDay: RETRIEVED_DAY,
    days: loadInputs(repoRoot).days,
    measure: spec.measure
  };
}

/**
 * Stores each body (JSON page, CSV or text file) in a temp raw dir by hash, builds a LockEntry
 * naming them in order, and returns a ReadInput for catalogue source `id`.
 */
export function fixtureInput(
  id: string,
  pages: { name: string; body: string }[],
  over: { scope?: Partial<Scope> } = {}
): ReadInput {
  const spec = specOf(id);
  const rawDir = tempRaw();
  const entry: LockEntry = {
    id,
    files: pages.map((p) => storeBytes(rawDir, p.name, `fixture:${p.name}`, Buffer.from(p.body))),
    retrievedAt: `${RETRIEVED_DAY}T00:00:00Z`,
    upstreamVersion: 'fixture',
    rowCount: 0,
    license: 'fixture',
    homepage: 'fixture'
  };
  return {
    spec,
    entry,
    rawDir,
    repoRoot,
    ctx: contextOf(spec),
    scope: { ...emptyScope(), ...over.scope }
  };
}

/** A scope with no permit in it. */
export function emptyScope(): Scope {
  return { permits: new Set(), extractPermits: new Set(), held: new Set(), named: new Set() };
}

/** A ReadInput for a hand-held catalogue source: entry null, the real repoRoot. */
export function handInput(id: string): ReadInput {
  const spec = specOf(id);
  return {
    spec,
    entry: null,
    rawDir: tempRaw(),
    repoRoot,
    ctx: contextOf(spec),
    scope: emptyScope()
  };
}
