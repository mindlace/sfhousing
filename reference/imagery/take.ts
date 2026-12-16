import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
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
import { SECOND_FILES, SITE_FILES } from './load';
import { labelsPath, roleDir } from './prepare';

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
const shownBuilding = z.strictObject({
  label: z.string(),
  lots: z.array(z.string()),
  address: z.string().nullable()
});
const labelsSchema = z.strictObject({
  site: z.string(),
  labels: z.record(z.string(), z.string()),
  buildings: z.array(shownBuilding)
});
const shownSchema = z.object({ site: z.string(), buildings: z.array(shownBuilding) });

/** The reader's file for a site and role, in the role's own cache folder (R30). */
export const readingsPath = (cacheDir: string, site: string, role: TakeRole): string =>
  join(roleDir(cacheDir, site, role), 'readings.json');

/** The folder a role's readings go to (R30): second apart, so it never feeds the evidence. */
export const takeFolder = (role: TakeRole): string =>
  role === 'second' ? SECOND_FILES : SITE_FILES;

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
 * Takes `<cacheDir>/<site>/<role>/readings.json` into the role's folder (`takeFolder`): the hand
 * site file for first and earth, a copy of it with no readings, made when missing, for second.
 * 0 taken (or nothing new), 1 refused (nothing written), 2 a file it needs is missing.
 */
export async function takeCommand(o: {
  repoRoot: string;
  cacheDir: string;
  site: string;
  role: TakeRole;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  const handPath = join(o.repoRoot, SITE_FILES, `${o.site}.json`);
  const readerPath = readingsPath(o.cacheDir, o.site, o.role);
  const labelsFile = labelsPath(o.cacheDir, o.site);
  const shownPath = join(o.cacheDir, 'sites', `${o.site}.json`);
  for (const path of [readerPath, labelsFile, shownPath, handPath])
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
    const parsedLabels = labelsSchema.safeParse(readJson(labelsFile));
    if (!parsedLabels.success) return refuse(issues(parsedLabels.error, labelsFile));
    const shown = shownSchema.parse(readJson(shownPath));
    const file = parsedLabels.data;
    // The labels must be those of the buildings the reader saw, or a letter lands on another
    // permit.
    if (file.site !== o.site) return refuse([`${o.site}: the labels file is of site ${file.site}`]);
    const keys = Object.keys(file.labels).sort();
    const shownLabels = shown.buildings.map((b) => b.label).sort();
    if (
      !isDeepStrictEqual(file.buildings, shown.buildings) ||
      !isDeepStrictEqual(keys, shownLabels)
    )
      return refuse([
        `${o.site}: the labels file differs from the buildings in the cache site file;` +
          ' run imagery prepare --cache-only and read again'
      ]);
    labels = file.labels;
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

  const targetPath = join(o.repoRoot, takeFolder(o.role), `${o.site}.json`);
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
