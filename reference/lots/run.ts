import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { verifyRaw, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import { loadInputs } from '../lib/build';
import { CannotRun } from '../lib/cannot-run';
import type { Claim, DerivedItem } from '../lib/claim';
import { allClaims, readEvidenceManifest } from '../lib/evidence';
import { keyOf } from '../lib/key';
import { readBuckets, readJson, writeBuckets, writeJson, type FileEntry } from '../lib/store';
import { readLotRows, readOutlines } from './file';
import { LOT_SOURCES, lotsInputs, type LotsInputs } from './key';
import { lotFile, mapLot, mappingItem, type How } from './map';

const HOWS: How[] = ['active', 'sub-lot', 'retired-stated', 'retired-inside', 'unmatched'];
const FETCH_HINT = 'run npm run pipeline -- fetch --restore';

export interface LotsManifest {
  form: 1;
  key: string;
  inputs: LotsInputs;
  lots: number;
  byHow: Record<How, number>;
  restored: number;
  noGeometry: number;
  /** The ids, as claims write them, whose active row states no lot; counted among unmatched. */
  noLotStated: string[];
  /** The ids, as claims write them, of sub-lots whose stated lot is retired. */
  baseRetired: string[];
  files: FileEntry[];
}

const MANIFEST = 'manifest.json';
const lotsDir = (dataDir: string): string => join(dataDir, 'lots');

/** Every lot id a claim is about or links to, with the smallest id among the claims that name it. */
export function lotIdsOf(claims: Iterable<Claim>): Map<string, string> {
  const first = new Map<string, string>();
  const see = (lot: string, claim: string): void => {
    const was = first.get(lot);
    if (was === undefined || claim < was) first.set(lot, claim);
  };
  for (const c of claims) {
    if (c.about.type === 'lot') see(c.about.id, c.id);
    if (c.link && c.link.type === 'lot') see(c.link.id, c.id);
  }
  return first;
}

/** CannotRun 'no lots under reference/data: run npx tsx reference/cli.ts lots' when absent. */
export function readLotsManifest(dataDir: string): LotsManifest {
  const m = readJson<LotsManifest>(join(lotsDir(dataDir), MANIFEST));
  if (!m) throw new CannotRun('no lots under reference/data: run npx tsx reference/cli.ts lots');
  return m;
}

export function* readLotItems(dataDir: string): Generator<DerivedItem> {
  const m = readLotsManifest(dataDir);
  yield* readBuckets(lotsDir(dataDir), m.files) as Generator<DerivedItem>;
}

/** The id as a claim writes it -> today's lot. */
export function readLots(dataDir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const i of readLotItems(dataDir)) out.set(i.about.id, i.link!.id);
  return out;
}

const bucketOf = (read: string): string => (/^[0-9]/.test(read) ? read[0] : 'other');
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The manifest when it holds the key and every file it names exists; null otherwise. */
function upToDate(dataDir: string, key: string): LotsManifest | null {
  const m = readJson<LotsManifest>(join(lotsDir(dataDir), MANIFEST));
  if (!m || m.key !== key) return null;
  const whole = m.files.every((f) => existsSync(join(lotsDir(dataDir), `${f.bucket}.ndjson.br`)));
  return whole ? m : null;
}

export interface LotsOptions {
  repoRoot: string;
  dataDir: string;
  rawDir: string;
  force?: boolean;
  /** The build's lock; read from the tree when not given. */
  buildLock?: Lock;
  out: (l: string) => void;
  err: (l: string) => void;
}

/** Maps every lot id the committed evidence names to today's lot: 0 ran, 2 could not run. */
export async function lotsCommand(o: LotsOptions): Promise<number> {
  try {
    const evidence = readEvidenceManifest(o.dataDir);
    const buildLock = o.buildLock ?? loadInputs(o.repoRoot).buildLock;
    const inputs = lotsInputs(o.repoRoot, evidence.key, buildLock);
    const key = keyOf(inputs);
    const current = upToDate(o.dataDir, key);
    if (current && !o.force) {
      o.out(`lots ${key} is up to date`);
      return 0;
    }
    // Both sources are checked against their locks before either is read.
    const entries = Object.values(LOT_SOURCES).map(
      (id) => buildLock.sources.find((s) => s.id === id) as LockEntry
    );
    const problems = await verifyRaw({ sources: entries }, o.rawDir);
    if (problems.length > 0) {
      throw new CannotRun(
        `cannot read the City's lot file:\n${problems.map((p) => `  ${p}`).join('\n')}\n` +
          `  ${FETCH_HINT}`
      );
    }
    const rows = await readLotRows(entries[0], o.rawDir);
    const { outlines, noGeometry } = readOutlines(entries[1], o.rawDir);
    const file = lotFile(rows, outlines);

    const byHow = Object.fromEntries(HOWS.map((h) => [h, 0])) as Record<How, number>;
    let restored = 0;
    const noLotStated: string[] = [];
    const baseRetired: string[] = [];
    const buckets = new Map<string, DerivedItem[]>();
    const named = lotIdsOf(allClaims(o.dataDir));
    for (const [raw, firstClaim] of [...named].sort((a, b) => cmp(a[0], b[0]))) {
      const m = mapLot(raw, file);
      byHow[m.how]++;
      if (m.restored) restored++;
      if (m.noLotStated) noLotStated.push(raw);
      if (m.baseRetired) baseRetired.push(raw);
      const b = bucketOf(m.read);
      const item = mappingItem(m, firstClaim);
      const list = buckets.get(b);
      if (list) list.push(item);
      else buckets.set(b, [item]);
    }
    const dir = lotsDir(o.dataDir);
    const before = readJson<LotsManifest>(join(dir, MANIFEST))?.files ?? [];
    const files = writeBuckets(dir, buckets, before);
    const manifest: LotsManifest = {
      form: 1,
      key,
      inputs,
      lots: named.size,
      byHow,
      restored,
      noGeometry,
      noLotStated,
      baseRetired,
      files
    };
    writeJson(join(dir, MANIFEST), manifest);
    o.out(`lots ${manifest.lots}`);
    for (const h of HOWS) o.out(`${h} ${byHow[h]}`);
    o.out(`restored ${restored}`);
    o.out(`no geometry ${noGeometry}`);
    const counted = (ids: string[]): string =>
      `${ids.length}${ids.length > 0 ? `: ${ids.join(', ')}` : ''}`;
    o.out(`no lot stated ${counted(noLotStated)}`);
    o.out(`stated lot retired ${counted(baseRetired)}`);
    o.out(key);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}

/** `key`'s lots line (`lots <key> current|stale|absent`), or with `files` the files it covers. */
export function lotsKeyCommand(o: {
  repoRoot: string;
  dataDir: string;
  files: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    const buildLock = loadInputs(o.repoRoot).buildLock;
    const evidence = readEvidenceManifest(o.dataDir);
    const inputs = lotsInputs(o.repoRoot, evidence.key, buildLock);
    if (o.files) {
      for (const f of inputs.files) o.out(f.path);
      return 0;
    }
    const key = keyOf(inputs);
    const m = readJson<LotsManifest>(join(lotsDir(o.dataDir), MANIFEST));
    o.out(`lots ${key} ${!m ? 'absent' : m.key === key ? 'current' : 'stale'}`);
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
