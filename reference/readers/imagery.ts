import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { sourceClaim } from '../lib/claim';
import { handFiles } from '../lib/key';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import {
  imagerySiteSchema,
  partnerChecksSchema,
  readingWhen,
  siteDocumentsSchema
} from '../imagery/files';

/** One committed hand file, parsed, with the sha256 of its bytes. */
function loadFile<T>(
  input: ReadInput,
  path: string,
  schema: z.ZodType<T>
): { data: T; sha256: string } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(join(input.repoRoot, path));
  } catch (e) {
    throw new CannotRun(`${path}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new CannotRun(`${path}: not JSON (${(e as Error).message})`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new CannotRun(`${path}: ${parsed.error.message}`);
  return { data: parsed.data, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/** The source's one file. */
function loadOne<T>(input: ReadInput, schema: z.ZodType<T>): { data: T; sha256: string } {
  const [path] = handFiles(input.repoRoot, input.spec);
  if (!path) throw new CannotRun(`${input.spec.id}: no path`);
  return loadFile(input, path, schema);
}

async function readImagery(input: ReadInput): Promise<ReadResult> {
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  let rows = 0;
  for (const path of handFiles(input.repoRoot, input.spec)) {
    const { data: site, sha256 } = loadFile(input, path, imagerySiteSchema);
    if (basename(path) !== `${site.site}.json`) {
      throw new CannotRun(`${path}: a site file is named for its site, ${site.site}.json`);
    }
    site.readings.forEach((r, index) => {
      const row: RowRef = { source: ctx.source, file: sha256, row: index, key: site.site };
      const { when, rawWhen } = readingWhen(r);
      claims.push(
        sourceClaim({
          row,
          tag: 'reading',
          about: { type: 'lot', id: site.site },
          event: 'image-reading',
          day: { when, rawWhen, implausible: null },
          field: 'ground',
          measure: measureOf(ctx.measure, 'image-reading'),
          values: {
            site: site.site,
            lots: site.lots.join(','),
            siteBuildings: site.buildings.join(','),
            source: r.source,
            image: r.image,
            link: r.link,
            ground: r.ground,
            work: r.work,
            ...(r.buildings ? { buildings: r.buildings.join(',') } : {}),
            readBy: r.readBy,
            role: r.role,
            read: r.read,
            note: r.note,
            ...(r.month !== undefined ? { month: r.month } : {}),
            ...(site.elsewhere?.length ? { siteElsewhere: JSON.stringify(site.elsewhere) } : {})
          }
        })
      );
      rows++;
    });
  }
  return { claims, rows, skipped: {} };
}

async function readPartnerChecks(input: ReadInput): Promise<ReadResult> {
  const { data, sha256 } = loadOne(input, partnerChecksSchema);
  const { ctx } = input;
  const claims = data.checks.map((c, index) =>
    sourceClaim({
      row: { source: ctx.source, file: sha256, row: index, key: c.thing },
      tag: 'verdict',
      day: null,
      about: { type: 'lot', id: c.lots[0] ?? c.unmatchedLots[0] },
      event: 'site-check',
      field: 'verdict',
      measure: measureOf(ctx.measure, 'site-check'),
      values: {
        project: c.project,
        thing: c.thing,
        verdict: c.verdict,
        checked: c.checked,
        restsOn: c.restsOn,
        lots: c.lots.join(','),
        unmatchedLots: c.unmatchedLots.join(','),
        note: c.note
      }
    })
  );
  return { claims, rows: data.checks.length, skipped: {} };
}

async function readSiteDocuments(input: ReadInput): Promise<ReadResult> {
  const { data, sha256 } = loadOne(input, siteDocumentsSchema);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string): void => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  data.entries.forEach((e, index) => {
    if (e.checked === null) return skip('not-checked');
    const { when, rawWhen } = readingWhen(e);
    claims.push(
      sourceClaim({
        row: { source: ctx.source, file: sha256, row: index, key: e.site },
        tag: 'document',
        about: { type: 'lot', id: e.site },
        event: 'site-document',
        day: { when, rawWhen, implausible: null },
        field: 'stated',
        measure: measureOf(ctx.measure, 'site-document'),
        values: {
          site: e.site,
          lots: e.lots.join(','),
          stated: e.stated,
          ...(e.buildings ? { buildings: e.buildings.join(',') } : {}),
          title: e.document.title,
          url: e.document.url,
          dated: e.document.dated,
          ...(e.document.page !== undefined ? { page: String(e.document.page) } : {}),
          quote: e.quote,
          address: e.address,
          checkedBy: e.checked.by,
          checked: e.checked.day
        }
      })
    );
  });
  for (let i = 0; i < data.searches.length; i++) skip('search-found-nothing');
  return { claims, rows: data.entries.length + data.searches.length, skipped };
}

export const imageryReader: ReaderEntry = { id: 'hand-imagery', read: readImagery };
export const partnerChecksReader: ReaderEntry = {
  id: 'hand-partner-checks',
  read: readPartnerChecks
};
export const siteDocumentsReader: ReaderEntry = {
  id: 'hand-site-documents',
  read: readSiteDocuments
};
