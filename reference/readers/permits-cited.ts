import { readFileSync } from 'node:fs';
import { rawPath, type LockEntry } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { sourceClaim } from '../lib/claim';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';
import { permitRowClaims } from './permits';

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/** The numbers the fetch asked for: the locked list, file 0 of the entry. */
function askedOf(input: ReadInput): { asked: string[]; pages: LockEntry } {
  const entry = entryOf(input);
  const [first, ...rest] = entry.files;
  if (!first || !first.name.endsWith('.asked.json')) {
    throw new CannotRun(`${input.spec.id}: the first locked file is not the asked list`);
  }
  let asked: unknown;
  try {
    asked = JSON.parse(readFileSync(rawPath(input.rawDir, first), 'utf8'));
  } catch (e) {
    throw new CannotRun(
      `${input.spec.id}: the asked list is not readable (${(e as Error).message})`
    );
  }
  if (!Array.isArray(asked) || !asked.every((a) => typeof a === 'string')) {
    throw new CannotRun(`${input.spec.id}: the asked list is not a list of numbers`);
  }
  return { asked, pages: { ...entry, files: rest } };
}

/**
 * The record's own extract of the permits that claims name. A row of a permit the two extracts
 * hold adds only its description (one claim); any other row is read as the permit reader reads
 * it, its row claim holding the description too. Notes: the numbers asked for, those with no row,
 * and those the readers before name that were not asked for (the fetch is older than the
 * evidence it was asked from).
 */
async function read(input: ReadInput): Promise<ReadResult> {
  const { asked, pages } = askedOf(input);
  const { ctx, scope } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const found = new Set<string>();
  let rows = 0;
  for (const page of pagesOf(pages, input.rawDir)) {
    page.rows.forEach((row, index) => {
      rows++;
      const id = text(row.permit_number);
      if (id === '') {
        skip('no-id');
        return;
      }
      found.add(id);
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key: id };
      if (!scope.extractPermits.has(id)) {
        claims.push(...permitRowClaims(row, ref, ctx, { description: true }));
        return;
      }
      const description = text(row.description);
      if (description === '') {
        skip('held-no-description');
        return;
      }
      claims.push(
        sourceClaim({
          row: ref,
          tag: 'description',
          about: { type: 'permit', id },
          event: 'status',
          day: null,
          field: 'description',
          measure: measureOf(ctx.measure, 'status'),
          values: { description }
        })
      );
    });
  }
  const askedSet = new Set(asked);
  const notes = {
    asked: asked.length,
    'asked-not-found': [...askedSet].filter((n) => !found.has(n)).length,
    'not-asked': [...scope.named].filter((n) => !askedSet.has(n)).length
  };
  return { claims, rows, skipped, notes };
}

export const permitsCitedReader: ReaderEntry = {
  id: 'datasf-permits-cited',
  scopes: false,
  contacts: 'contact-prose/v1',
  names: 'contact-names/v1',
  read
};
