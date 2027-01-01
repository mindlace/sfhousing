/** The committed sizes, read one way by the reports, the replay and the tests. */
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { readJson, type FileEntry } from '../lib/store';
import {
  jobSizeSchema,
  lotShapeSchema,
  projectSizeSchema,
  spreadsSchema,
  thingSizeSchema,
  type JobSize,
  type LotShape,
  type ProjectSize,
  type Spreads,
  type ThingSize
} from './form';
import { hashOf, readRows } from './store';

export interface Sizes {
  things: Map<string, ThingSize>;
  jobs: JobSize[];
  projects: Map<string, ProjectSize>;
  lots: Map<string, LotShape>;
  spreads: Spreads;
}

const files: z.ZodType<FileEntry[]> = z.array(
  z.strictObject({ bucket: z.string(), items: z.number(), sha256: z.string() })
);
/**
 * The key, the files of each folder of rows and the spreads' hash; its other fields are not read
 * here.
 */
const manifestSchema = z.object({
  ...{ key: z.string(), spreads: z.string() },
  ...{ things: files, jobs: files, projects: files, lots: files }
});

function read<T>(path: string, schema: z.ZodType<T>): T {
  const json = readJson<unknown>(path);
  if (json === null) {
    throw new CannotRun(`${path}: missing; make the sizes with npx tsx reference/cli.ts sizes`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new CannotRun(`${path}: ${parsed.error.message}`);
  return parsed.data;
}

/** The sizes as they are committed, with the key of what they were made from. */
export interface CommittedSizes extends Sizes {
  key: string;
}

/** `dataDir` is reference/data. */
export function readSizes(dataDir: string): CommittedSizes {
  const dir = join(dataDir, 'sizes');
  const manifest = read(join(dir, 'manifest.json'), manifestSchema);
  const path = join(dir, 'spreads.json');
  const spreads = read(path, spreadsSchema);
  if (hashOf(spreads) !== manifest.spreads)
    throw new CannotRun(`${path}: does not hash to ${manifest.spreads}`);
  const things = readRows(join(dir, 'things'), manifest.things, thingSizeSchema);
  const projects = readRows(join(dir, 'projects'), manifest.projects, projectSizeSchema);
  const lots = readRows(join(dir, 'lots'), manifest.lots, lotShapeSchema);
  return {
    key: manifest.key,
    things: new Map(things.map((t) => [t.thing, t])),
    jobs: readRows(join(dir, 'jobs'), manifest.jobs, jobSizeSchema),
    projects: new Map(projects.map((p) => [p.project, p])),
    lots: new Map(lots.map((l) => [l.lot, l])),
    spreads
  };
}
