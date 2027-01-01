// Results that did not change: a folder of small files, one for each thing a step works on, named
// by the hash of all that the work was given. What makes each result again: docs/dev/pipeline.md,
// "Kept results".
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './atomic';
import { canonicalJson } from './lock';

export interface Keeper {
  /** `<cache>/kept`, or a folder of the run's own when nothing is to outlive it. */
  dir: string;
  /** Make everything again, and write over what was kept. */
  force: boolean;
  /** Kept results made again in each run, picked at random. */
  sample: number;
  out: (line: string) => void;
}

export const KEPT_SAMPLE = 300;
/** A result not used for this long may be cleared (`cache kept --clean`). */
export const KEEP_DAYS = 30;
export const DAY_MS = 24 * 3600 * 1000;

export interface KeptWork<I, R> {
  /** `[a-z-]+`, the folder's name. */
  step: string;
  /** `keptCodeHash` of what the work runs. */
  code: string;
  /** Each `input` is plain JSON and holds all that the work may look at. */
  items: Iterable<{ id: string; input: I }> | AsyncIterable<{ id: string; input: I }>;
  /** Is given the input as it reads back from the text that was hashed. */
  work: (input: I) => R | Promise<R>;
  /** False for a result that another run is to make again, as of an error that may pass. */
  keeps?: (result: R) => boolean;
}

export interface KeptRun<R> {
  made: number;
  kept: number;
  /** The result of `id`, always read from its text: the same whether it was made or kept. */
  read(id: string): R;
}

interface Sampled {
  at: number;
  id: string;
  file: string;
  text: string;
}

/**
 * Whether `file` holds a result; one that does is marked as used, at most once a day. One that
 * `cache kept --clean` removes meanwhile is not held.
 */
function holds(file: string): boolean {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (stat === undefined || stat.size === 0) return false;
  const now = new Date();
  if (now.getTime() - stat.mtimeMs <= DAY_MS) return true;
  try {
    utimesSync(file, now, now);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return false;
  }
}

/** The result of each item, from the folder where it is kept and else from `work`. */
export async function keepEach<I, R>(keeper: Keeper, w: KeptWork<I, R>): Promise<KeptRun<R>> {
  const { step, code, items, work, keeps } = w;
  const fileOf = (key: string): string => join(keeper.dir, step, key.slice(0, 2), key);
  const make = async (text: string): Promise<string> =>
    JSON.stringify(await work(JSON.parse(text) as I));
  const keys = new Map<string, string>();
  /** The results of this run that are not kept, by key. */
  const passing = new Map<string, string>();
  const sample: Sampled[] = [];
  let made = 0;
  let kept = 0;
  for await (const { id, input } of items) {
    if (keys.has(id)) throw new Error(`${step}: the id ${id} came twice`);
    const text = canonicalJson(input);
    const key = createHash('sha256').update(canonicalJson({ step, code, input })).digest('hex');
    const file = fileOf(key);
    keys.set(id, key);
    if (keeper.force || !holds(file)) {
      const result = await make(text);
      made++;
      if (keeps && !keeps(JSON.parse(result) as R)) {
        // one kept before, that `force` is to write over
        rmSync(file, { force: true });
        passing.set(key, result);
        continue;
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileAtomic(file, result);
      continue;
    }
    // A reservoir: each kept item is as likely as any other to be in the sample at the end.
    const at = kept++;
    const slot = at < keeper.sample ? at : Math.floor(Math.random() * kept);
    if (slot < keeper.sample) sample[slot] = { at, id, file, text };
  }
  for (const { id, file, text } of sample.sort((a, b) => a.at - b.at)) {
    const again = await make(text);
    if (again !== readFileSync(file, 'utf8')) {
      if (keeps && !keeps(JSON.parse(again) as R))
        throw new Error(
          `${step}: the check of ${id} failed, which says nothing of the result kept: ${again}`
        );
      throw new Error(
        `${step}: the kept result of ${id} is not what its inputs give: run it again with --force`
      );
    }
  }
  keeper.out(`${step}: ${kept} kept, ${made} made, ${sample.length} checked again`);
  return {
    made,
    kept,
    read(id) {
      const key = keys.get(id);
      if (key === undefined) throw new Error(`${step}: no result of ${id}`);
      const text = passing.get(key) ?? readFileSync(fileOf(key), 'utf8');
      try {
        return JSON.parse(text) as R;
      } catch (cause) {
        throw new Error(
          `${step}: the kept result of ${id} does not parse: remove ${fileOf(key)} and run the ` +
            'same command again, which makes it anew',
          { cause }
        );
      }
    }
  };
}

/** The shared keeper of a live run, or one in a temporary folder; `close` removes the latter. */
export function keeperFor(o: {
  keptDir: string | null;
  force?: boolean;
  out: (line: string) => void;
}): Keeper & { close(): void } {
  const dir = o.keptDir ?? mkdtempSync(join(tmpdir(), 'sfh-kept-'));
  return {
    dir,
    force: o.force ?? false,
    sample: KEPT_SAMPLE,
    out: o.out,
    close() {
      if (o.keptDir === null) rmSync(dir, { recursive: true, force: true });
    }
  };
}
