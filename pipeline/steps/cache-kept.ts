// `cache kept`: what the store of kept results holds (lib/kept.ts), and clearing what no run uses.
import { readdirSync, rmSync, statSync, type Dirent, type Stats } from 'node:fs';
import { join } from 'node:path';
import { sharedCache } from '../lib/cache-root';
import { DAY_MS, KEEP_DAYS } from '../lib/kept';

/** What a folder holds, or nothing when there is none: another run may remove one meanwhile. */
function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return [];
  }
}

function* filesUnder(dir: string): Generator<{ name: string; path: string; stat: Stats }> {
  for (const entry of entriesOf(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* filesUnder(path);
      continue;
    }
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat) yield { name: entry.name, path, stat };
  }
}

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

/** Prints what each step keeps, and with `clean` removes what is out of use; gives the exit code. */
export function cacheKept(o: {
  /** The cache root. */
  root: string;
  clean: boolean;
  now?: number;
  out: (line: string) => void;
}): number {
  const { clean, now = Date.now(), out } = o;
  const { kept, roofsWork } = sharedCache(o.root);
  const steps = entriesOf(kept).filter((e) => e.isDirectory());
  for (const step of steps.map((e) => e.name).sort()) {
    let results = 0;
    let bytes = 0;
    let unused = 0;
    let temporary = 0;
    for (const { name, path, stat } of filesUnder(join(kept, step))) {
      const age = now - stat.mtimeMs;
      const isResult = /^[0-9a-f]{64}$/.test(name);
      const over = age > (isResult ? KEEP_DAYS : 1) * DAY_MS;
      if (isResult) {
        results++;
        bytes += stat.size;
        if (over) unused++;
      } else if (over) temporary++;
      if (clean && over) rmSync(path, { force: true });
    }
    out(`${step} ${results} results ${gigabytes(bytes)}, ${unused} not used for ${KEEP_DAYS} days`);
    if (clean) out(`${step}: removed ${unused} not used and ${temporary} temporary`);
  }
  let work = 0;
  for (const { stat } of filesUnder(roofsWork)) work += stat.size;
  out(`roofs-work ${gigabytes(work)}, not cleared here`);
  return 0;
}
