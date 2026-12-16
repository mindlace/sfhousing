import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { format, resolveConfig } from 'prettier';
import { z } from 'zod';
import { checkSite } from './check';
import {
  GROUND,
  IMAGE_SOURCES,
  imagerySiteSchema,
  WORK,
  type ImageReading,
  type ImagerySite
} from './files';
import { SITE_FILES } from './load';
import { labelsPath } from './prepare';

/**
 * `imagery take`: a reader's readings file, written outside the repository with building labels
 * (R27), mapped to permits, given its role and `readBy`, checked as `imagery check` would, and
 * merged into the site file. A reading already there is never dropped or changed.
 */

export const TAKE_ROLES = ['first', 'second', 'earth'] as const;
export type TakeRole = (typeof TAKE_ROLES)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const label = z.string().regex(/^[A-Z]{1,3}$/);

/** A reader's reading: the site file's fields but role and readBy, with labels for buildings. */
const readerReading = z.strictObject({
  source: z.enum(IMAGE_SOURCES),
  image: z.string().min(1),
  day: day.optional(),
  month: z.string().optional(),
  year: z.number().int().optional(),
  link: z.string(),
  ground: z.enum(GROUND),
  work: z.enum(WORK),
  buildings: z.array(label).min(1).nullable(),
  read: day,
  note: z.string()
});
export const readerFileSchema = z.strictObject({
  control: z.array(z.strictObject({ lat: z.number(), lon: z.number() })).optional(),
  readings: z.array(readerReading)
});
const labelsSchema = z.strictObject({ site: z.string(), labels: z.record(z.string(), z.string()) });

/** The reader's file for a site and role, in the site's cache folder. */
export const readingsPath = (cacheDir: string, site: string, role: TakeRole): string =>
  join(cacheDir, site, `readings-${role}.json`);

const posix = (p: string): string => p.split(sep).join('/');
const sameReading = (a: ImageReading, b: ImageReading): boolean =>
  a.source === b.source &&
  a.image === b.image &&
  a.role === b.role &&
  JSON.stringify(a.buildings) === JSON.stringify(b.buildings);

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Takes `<cacheDir>/<site>/readings-<role>.json` into the site file (`dir` null) or into
 * `<dir>/<site>.json`, made from the site file with no readings when it is not there. 0 taken
 * (or nothing new), 1 refused (nothing written), 2 a file it needs is missing.
 */
export async function takeCommand(o: {
  repoRoot: string;
  cacheDir: string;
  site: string;
  role: TakeRole;
  dir: string | null;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  const handPath = join(o.repoRoot, SITE_FILES, `${o.site}.json`);
  const readerPath = readingsPath(o.cacheDir, o.site, o.role);
  const labelsFile = labelsPath(o.cacheDir, o.site);
  for (const path of [readerPath, labelsFile, handPath])
    if (!existsSync(path)) {
      o.err(`no ${path}`);
      return 2;
    }
  const refuse = (lines: string[]): number => {
    for (const l of lines) o.err(l);
    return 1;
  };
  const issues = (e: z.ZodError, where: string): string[] =>
    e.issues.map((i) => `${where}: ${i.path.join('.') || '(file)'} ${i.message}`);

  let reader: z.infer<typeof readerFileSchema>;
  let labels: Record<string, string>;
  let hand: ImagerySite;
  try {
    const parsedReader = readerFileSchema.safeParse(readJson(readerPath));
    if (!parsedReader.success) return refuse(issues(parsedReader.error, readerPath));
    reader = parsedReader.data;
    labels = labelsSchema.parse(readJson(labelsFile)).labels;
    hand = imagerySiteSchema.parse(readJson(handPath));
  } catch (e) {
    return refuse([`cannot read: ${(e as Error).message}`]);
  }

  const unknown = new Set<string>();
  const taken: ImageReading[] = reader.readings.map((r) => {
    const buildings =
      r.buildings === null
        ? null
        : r.buildings.map((l) => {
            if (labels[l] === undefined) unknown.add(l);
            return labels[l] ?? l;
          });
    const when =
      r.day !== undefined ? { day: r.day } : r.month !== undefined ? { month: r.month } : {};
    return {
      source: r.source,
      image: r.image,
      ...when,
      ...(r.year !== undefined ? { year: r.year } : {}),
      link: r.link,
      ground: r.ground,
      work: r.work,
      buildings,
      readBy: 'model',
      role: o.role,
      read: r.read,
      note: r.note
    };
  });
  if (unknown.size > 0)
    return refuse([...unknown].sort().map((l) => `${o.site}: no building labelled ${l}`));

  const targetPath = o.dir === null ? handPath : join(resolve(o.repoRoot, o.dir), `${o.site}.json`);
  let target: ImagerySite;
  if (existsSync(targetPath)) {
    const parsed = imagerySiteSchema.safeParse(readJson(targetPath));
    if (!parsed.success) return refuse(issues(parsed.error, targetPath));
    target = parsed.data;
  } else {
    const { control: _control, ...rest } = hand;
    void _control;
    target = { ...rest, readings: [] };
  }

  const problems: string[] = [];
  let control = target.control;
  if (reader.control) {
    if (control === undefined) control = reader.control;
    else if (!isDeepStrictEqual(control, reader.control))
      problems.push(`${o.site}: the readings file's control differs from the site file's`);
  }
  const readings = [...target.readings];
  let added = 0;
  for (const r of taken) {
    const at = readings.findIndex((x) => sameReading(x, r));
    if (at === -1) {
      readings.push(r);
      added++;
    } else if (!isDeepStrictEqual(readings[at], r))
      problems.push(`${o.site}: would change reading ${at + 1} (${r.source} ${r.image})`);
  }
  if (problems.length > 0) return refuse(problems);

  const merged = imagerySiteSchema.safeParse({
    ...target,
    ...(control !== undefined ? { control } : {}),
    readings
  });
  if (!merged.success) return refuse(issues(merged.error, targetPath));
  const checked = checkSite(merged.data, o.cacheDir);
  if (checked.length > 0) return refuse(checked);

  if (added === 0 && isDeepStrictEqual(merged.data, target)) {
    o.out(`nothing new for ${o.site} (${o.role})`);
    return 0;
  }
  const options = (await resolveConfig(targetPath)) ?? {};
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(
    targetPath,
    await format(JSON.stringify(merged.data), { ...options, filepath: targetPath })
  );
  const shown = posix(relative(o.repoRoot, targetPath));
  o.out(`took ${added} readings for ${o.site} (${o.role}) into ${shown}`);
  return 0;
}
