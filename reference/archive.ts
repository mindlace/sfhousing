import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tempSibling } from '../pipeline/lib/atomic';
import { canonicalJson, readLock, sha256File } from '../pipeline/lib/lock';
import { wranglerTarget, type R2Target } from '../pipeline/lib/r2';
import { readFindings } from './group/findings';
import { readWorked, type Doc } from './group/worked';
import { CannotRun } from './lib/cannot-run';
import { readReferenceLock } from './lib/catalogue';
import { SIZES_LOCK_PATH } from './sizes/energy';

/**
 * `archive` and `restore`: the record's own sources, the sizes' own, and the documents its findings rest on, kept
 * in the private `sources/` folder of the R2 bucket, which no route serves.
 */

const PRIVATE = 'private, no-store';
/** Transfers at once. */
const CONCURRENCY = 8;
/** Tries after the first, waiting 1, 2 and 4 seconds. */
const RETRIES = 3;

/**
 * Whose documents are archived: public bodies' records, Wikipedia (CC BY-SA), and the press and
 * company pages the owner allowed on 2026-12-24, as private copies of pages the findings cite. A
 * host's subdomains are included. A document from any other host is named as held back and never
 * sent: a new host is the owner's decision.
 */
export const ARCHIVED_HOSTS = [
  'sfgov.org',
  'sf.gov',
  'sfplanning.org',
  'sfplanning.s3.amazonaws.com',
  'sfocii.org',
  'sfbos.org',
  'sfport.com',
  'sfmta.com',
  'sfmohcd.org',
  'ca.gov',
  'wikipedia.org',
  'archive.org',
  'bisnow.com',
  'nbcbayarea.com',
  'richmondsunsetnews.com',
  'sfist.com',
  'sfyimby.com',
  'skyscrapercenter.com',
  'socketsite.com'
];

export interface Item {
  sha256: string;
  archiveKey: string;
  /** What to call it in a message. */
  name: string;
}
/** Files archived together: a source of the lock, or `documents`. */
export interface Group {
  id: string;
  items: Item[];
}

const hostOf = (url: string): string => new URL(url).hostname.toLowerCase();
const mayArchive = (url: string): boolean =>
  ARCHIVED_HOSTS.some((h) => hostOf(url) === h || hostOf(url).endsWith(`.${h}`));

/** Every file committed data names by hash: each once, the documents held back apart. */
export function archiveGroups(repoRoot: string): { groups: Group[]; held: Item[] } {
  const sizesLock = join(repoRoot, SIZES_LOCK_PATH);
  const sources = [
    ...readReferenceLock(repoRoot).sources,
    ...(existsSync(sizesLock) ? readLock(sizesLock).sources : [])
  ];
  const groups: Group[] = sources.map((s) => ({
    id: s.id,
    items: s.files.map((f) => ({ sha256: f.sha256, archiveKey: f.archiveKey, name: f.name }))
  }));
  const docs: Doc[] = [
    ...readFindings(repoRoot).findings.map((f) => f.document),
    ...readWorked(repoRoot).flatMap((c) => c.relations.map((r) => r.document))
  ];
  const send = new Map<string, Item>();
  const held = new Map<string, Item>();
  for (const d of docs)
    for (const sha256 of [d.sha256, d.text])
      if (sha256 !== null)
        (mayArchive(d.url) ? send : held).set(sha256, {
          sha256,
          archiveKey: `sources/${sha256}`,
          name: d.url
        });
  for (const sha256 of send.keys()) held.delete(sha256);
  const byHash = (m: Map<string, Item>): Item[] =>
    [...m.values()].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  if (send.size > 0) groups.push({ id: 'documents', items: byHash(send) });
  return { groups, held: byHash(held) };
}

/** Written once every file of a group is archived: its presence skips the group's probes. */
export function markerKey(group: Group): string {
  const keys = group.items.map((i) => i.archiveKey).sort();
  const hash = createHash('sha256').update(canonicalJson(keys)).digest('hex');
  return `sources/reference-${group.id}-${hash}.json`;
}

export interface TransferOpts {
  repoRoot: string;
  rawDir: string;
  /** The private bucket; default the real one, through Wrangler's sign-in. */
  target?: R2Target;
  concurrency?: number;
  /** Backoff wait; injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  out: (l: string) => void;
  err: (l: string) => void;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** `fn` over the items, several at a time; each item's failure is printed. Returns their count. */
async function each(
  items: Item[],
  o: TransferOpts,
  fn: (i: Item) => Promise<void>
): Promise<number> {
  let next = 0;
  let failed = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (e) {
        failed++;
        o.err(`${item.name}: ${messageOf(e)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: o.concurrency ?? CONCURRENCY }, worker));
  return failed;
}

/** One R2 call, tried again after a failure. */
async function retried<T>(o: TransferOpts, call: () => Promise<T>): Promise<T> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      if (attempt >= RETRIES) throw e;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

async function checkHash(path: string, item: Item, where: string): Promise<void> {
  const actual = await sha256File(path);
  if (actual !== item.sha256) throw new Error(`${where} hashes to ${actual}, not ${item.sha256}`);
}

function readGroups(o: TransferOpts): ReturnType<typeof archiveGroups> | null {
  try {
    return archiveGroups(o.repoRoot);
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return null;
  }
}

/**
 * Sends each file the archive does not hold. A file it holds is read back and checked, never sent
 * again. 0 all archived, 1 a file failed, 2 the committed files do not read.
 */
export async function archiveCommand(o: TransferOpts): Promise<number> {
  const read = readGroups(o);
  if (read === null) return 2;
  const target = o.target ?? wranglerTarget({ local: false });
  const tmp = mkdtempSync(join(tmpdir(), 'reference-archive-'));
  let anyFailed = false;
  try {
    for (const g of read.groups) {
      const marker = markerKey(g);
      try {
        if (await retried(o, () => target.exists(marker))) {
          o.out(`${g.id}: ${g.items.length} archived before`);
          continue;
        }
        let sent = 0;
        const failed = await each(g.items, o, async (item) => {
          const back = join(tmp, item.sha256);
          try {
            if (await retried(o, () => target.get(item.archiveKey, back))) {
              await checkHash(back, item, `the archive's ${item.archiveKey}`);
              return;
            }
          } finally {
            rmSync(back, { force: true });
          }
          const raw = join(o.rawDir, item.sha256);
          if (!existsSync(raw))
            throw new Error(`${item.sha256} is neither archived nor in the raw cache`);
          await checkHash(raw, item, raw);
          await retried(o, () =>
            target.put(item.archiveKey, raw, 'application/octet-stream', PRIVATE)
          );
          sent++;
        });
        o.out(
          `${g.id}: ${sent} sent, ${g.items.length - sent - failed} archived before` +
            (failed > 0 ? `, ${failed} failed` : '')
        );
        if (failed > 0) {
          anyFailed = true;
          continue;
        }
        const file = join(tmp, 'marker.json');
        writeFileSync(file, JSON.stringify({ id: g.id, keys: g.items.map((i) => i.archiveKey) }));
        await retried(o, () => target.put(marker, file, 'application/json', PRIVATE));
      } catch (e) {
        anyFailed = true;
        o.err(`${g.id}: ${messageOf(e)}`);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (const h of read.held) o.out(`held back, terms unclear: ${h.sha256} ${h.name}`);
  return anyFailed ? 1 : 0;
}

/**
 * Downloads each file the raw cache lacks, checked by its sha256 before it lands. 0 every file is
 * there, 1 one failed, 2 the committed files do not read.
 */
export async function restoreCommand(o: TransferOpts): Promise<number> {
  const read = readGroups(o);
  if (read === null) return 2;
  const target = o.target ?? wranglerTarget({ local: false });
  mkdirSync(o.rawDir, { recursive: true });
  let anyFailed = false;
  for (const g of read.groups) {
    const missing = g.items.filter((i) => !existsSync(join(o.rawDir, i.sha256)));
    const failed = await each(missing, o, async (item) => {
      const dest = join(o.rawDir, item.sha256);
      const part = tempSibling(dest);
      try {
        if (!(await retried(o, () => target.get(item.archiveKey, part))))
          throw new Error(`${item.archiveKey} is not in the archive`);
        await checkHash(part, item, `the archive's ${item.archiveKey}`);
        renameSync(part, dest);
      } finally {
        rmSync(part, { force: true });
      }
    });
    if (failed > 0) anyFailed = true;
    o.out(
      `${g.id}: ${missing.length - failed} downloaded, ${g.items.length - missing.length} here before` +
        (failed > 0 ? `, ${failed} failed` : '')
    );
  }
  for (const h of read.held)
    if (!existsSync(join(o.rawDir, h.sha256)))
      o.out(`not archived, terms unclear: ${h.sha256} ${h.name}`);
  return anyFailed ? 1 : 0;
}
