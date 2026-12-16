import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  projectsDir,
  readProjectsManifest,
  readThingsManifest,
  thingsDir,
  type ThingsFolder
} from '../history/store';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import { readEvidenceManifest } from '../lib/evidence';
import { readBucket, type FileEntry } from '../lib/store';
import {
  imagerySiteSchema,
  partnerChecksSchema,
  type ImagerySite,
  type PartnerCheck
} from './files';

/**
 * What the reading list reads: its rules, the record's date, the committed history's items, the
 * partner's verdicts and the site files. Each file read here is parsed by one helper.
 */

/** A JSON file checked against `schema`; null when `absent` allows it and there is none. */
function readChecked<T>(path: string, schema: z.ZodType<T>, absent: 'null'): T | null;
function readChecked<T>(path: string, schema: z.ZodType<T>): T;
function readChecked<T>(path: string, schema: z.ZodType<T>, absent?: 'null'): T | null {
  if (absent === 'null' && !existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${path}: cannot read (${(e as Error).message})`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new CannotRun(`${path}: ${parsed.error.message}`);
  return parsed.data;
}

export const IMAGERY_LIST_RULES = 'reference/rules/imagery-list.json';
export const PARTNER_CHECKS = 'reference/hand/partner-checks.json';
/** One site file per site, named by its smallest lot; the second reader's apart. */
export const SITE_FILES = 'reference/hand/imagery';
export const SECOND_FILES = 'reference/known/imagery-second';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rulesSchema = z.strictObject({
  version: z.number().int(),
  minHomes: z.number().int().positive(),
  authorisedFrom: day,
  quietYears: z.number().int().positive(),
  recordDateSource: z.string().min(1),
  named: z.array(z.strictObject({ permit: z.string().min(1), why: z.string().min(1) })),
  finishedFrom: day,
  finishedEach: z.number().int().positive(),
  finishedSeed: z.string().min(1),
  largeSiteSquareMetres: z.number().positive(),
  paddingMetres: z.number().nonnegative()
});
export type ImageryListRules = z.infer<typeof rulesSchema>;

/** CannotRun naming the file when it is missing or does not parse. */
export function readListRules(repoRoot: string): ImageryListRules {
  return readChecked(join(repoRoot, IMAGERY_LIST_RULES), rulesSchema);
}

/** The day `recordDateSource` was retrieved, as the committed evidence manifest holds it. */
export function recordDate(dataDir: string, rules: ImageryListRules): string {
  const source = readEvidenceManifest(dataDir).inputs.sources.find(
    (s) => s.id === rules.recordDateSource
  );
  if (!source?.retrievedDay)
    throw new CannotRun(`the evidence has no retrieval day for ${rules.recordDateSource}`);
  return source.retrievedDay;
}

/** Every item of one history folder; a folder the manifest does not name has none. */
function folderItems(
  dir: string,
  files: Partial<Record<string, FileEntry[]>>,
  folder: string
): DerivedItem[] {
  const out: DerivedItem[] = [];
  for (const entry of files[folder] ?? [])
    out.push(...(readBucket(join(dir, folder), entry) as DerivedItem[]));
  return out;
}

/** The partner's verdicts as committed. */
export function readPartnerChecks(repoRoot: string): PartnerCheck[] {
  return readChecked(join(repoRoot, PARTNER_CHECKS), partnerChecksSchema).checks;
}

/** A site file under `dir`, or null when there is none; CannotRun when it does not parse. */
export function readSiteFile(dir: string, site: string): ImagerySite | null {
  return readChecked(join(dir, `${site}.json`), imagerySiteSchema, 'null');
}

/**
 * The list's input from the committed history, the partner's verdicts and the rules, each read
 * once; with the permits the City delivered and each imaged site's partner outcomes.
 */
export function readListInput(repoRoot: string, dataDir: string) {
  const rules = readListRules(repoRoot);
  const things = readThingsManifest(dataDir);
  const projects = readProjectsManifest(dataDir);
  const items = (folder: ThingsFolder) => folderItems(thingsDir(dataDir), things.files, folder);
  const thingItems = items('things');
  const input = {
    thingItems,
    eventItems: items('events'),
    figureItems: items('figures'),
    memberItems: folderItems(projectsDir(dataDir), projects.files, 'members'),
    partner: readPartnerChecks(repoRoot),
    rules,
    recordDate: recordDate(dataDir, rules)
  };
  const delivered = new Set(
    thingItems
      .filter((t) => t.values.state === 'delivered' && t.about.type === 'permit')
      .map((t) => t.about.id)
  );
  const partnerOf = new Map<string, { outcome: string }[]>();
  for (const s of items('imagery-sites'))
    partnerOf.set(s.about.id, JSON.parse(s.values.partner ?? '[]'));
  return { input, delivered, partnerOf };
}
