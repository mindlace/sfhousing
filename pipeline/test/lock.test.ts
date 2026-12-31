import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** The files that were read, by their base name. */
const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const createReadStream = (file: string) => {
    reads.push(file.slice(file.lastIndexOf('/') + 1));
    return real.createReadStream(file);
  };
  return { ...real, default: { ...real, createReadStream }, createReadStream };
});

import {
  archiveKeyFor,
  canonicalJson,
  isCommittedLock,
  readLock,
  sha256File,
  verifyRaw,
  writeLock,
  type Lock
} from '../lib/lock';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-test-'));
  return dir;
}

async function makeLock(dir: string): Promise<Lock> {
  const files = [];
  for (const [name, content] of [
    ['page-000.geojson', 'hello'],
    ['buildings.parquet', 'world']
  ]) {
    const tmp = path.join(dir, `tmp-${name}`);
    fs.writeFileSync(tmp, content);
    const sha = await sha256File(tmp);
    fs.renameSync(tmp, path.join(dir, sha));
    files.push({
      url: 'https://x/' + name,
      sha256: sha,
      bytes: content.length,
      archiveKey: archiveKeyFor(sha, name),
      name
    });
  }
  return {
    sources: [
      {
        id: 'src-a',
        files: [files[0]],
        retrievedAt: '2026-10-10T00:00:00.000Z',
        upstreamVersion: 'v',
        rowCount: 1,
        license: 'L',
        homepage: 'https://h'
      },
      {
        id: 'src-b',
        files: [files[1]],
        retrievedAt: '2026-10-10T00:00:00.000Z',
        upstreamVersion: 'v',
        rowCount: 1,
        license: 'L',
        homepage: 'https://h'
      }
    ]
  };
}

describe('lock', () => {
  it('canonicalJson sorts keys recursively without whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });
  it('archiveKeyFor keeps the extension of the name', () => {
    const sha = 'f'.repeat(64);
    expect(archiveKeyFor(sha, 'page-000.geojson')).toBe(`sources/${sha}.geojson`);
  });
  it('verifyRaw passes for intact files and names the source on corruption', async () => {
    const dir = setup();
    const lock = await makeLock(dir);
    expect(await verifyRaw(lock, dir)).toEqual([]);
    const target = path.join(dir, lock.sources[1].files[0].sha256);
    const buf = fs.readFileSync(target);
    buf[0] ^= 0xff;
    fs.writeFileSync(target, buf);
    const msgs = await verifyRaw(lock, dir);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('src-b');
  });
  it('verifyRaw reports missing files', async () => {
    const dir = setup();
    const lock = await makeLock(dir);
    fs.rmSync(path.join(dir, lock.sources[0].files[0].sha256));
    const msgs = await verifyRaw(lock, dir);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('src-a');
  });
  it('writeLock/readLock round-trip with canonical formatting and sorted sources', async () => {
    const dir = setup();
    const lock = await makeLock(dir);
    const p = path.join(dir, 'sources.lock.json');
    writeLock(p, { sources: [...lock.sources].reverse() });
    const text = fs.readFileSync(p, 'utf8');
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "sources"');
    expect(readLock(p)).toEqual(lock);
  });
});

describe('verifyRaw checks each file once', () => {
  /** A lock of one file, and what the test does to that file. */
  async function one() {
    const dir = setup();
    const { sources } = await makeLock(dir);
    const lock: Lock = { sources: [sources[0]] };
    const { sha256, name } = lock.sources[0].files[0];
    const file = path.join(dir, sha256);
    const mark = path.join(dir, '.checked', sha256);
    reads.length = 0;
    return { dir, lock, sha256, name, file, mark };
  }
  /** Other bytes of the same length, with the time the file had. */
  function damageUnseen(file: string) {
    const { atime, mtime } = fs.statSync(file);
    fs.writeFileSync(file, 'jello');
    fs.utimesSync(file, atime, mtime);
  }
  const later = (file: string) => fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));

  it('reads a file once, and not again while its size and time stay', async () => {
    const { dir, lock, sha256 } = await one();
    expect(await verifyRaw(lock, dir)).toEqual([]);
    expect(await verifyRaw(lock, dir)).toEqual([]);
    expect(reads).toEqual([sha256]);
  });
  it('reads it again when its time changed, and names it when it is damaged', async () => {
    const { dir, lock, sha256, name, file } = await one();
    await verifyRaw(lock, dir);
    later(file);
    expect(await verifyRaw(lock, dir)).toEqual([]);
    expect(reads).toEqual([sha256, sha256]);
    fs.writeFileSync(file, 'jello');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 9000));
    expect(await verifyRaw(lock, dir)).toEqual([
      expect.stringMatching(`^src-a: sha256 mismatch for ${name} \\(expected ${sha256}, got `)
    ]);
  });
  it('reads it again when its size changed', async () => {
    const { dir, lock, file } = await one();
    // whole seconds, which every file system gives back as they were set
    const time = new Date(1_700_000_000_000);
    fs.utimesSync(file, time, time);
    await verifyRaw(lock, dir);
    fs.appendFileSync(file, '!');
    fs.utimesSync(file, time, time);
    expect(await verifyRaw(lock, dir)).toEqual([expect.stringContaining('sha256 mismatch')]);
    expect(reads).toHaveLength(2);
  });
  it('reads it again when it changed while it was read', async () => {
    const { dir, lock, file } = await one();
    const first = verifyRaw(lock, dir);
    later(file); // the reading has begun, and its bytes stay right
    expect(await first).toEqual([]);
    await verifyRaw(lock, dir);
    expect(reads).toHaveLength(2);
  });
  it('never marks a damaged file', async () => {
    const { dir, lock, file, mark } = await one();
    fs.writeFileSync(file, 'jello');
    for (let run = 0; run < 2; run++)
      expect(await verifyRaw(lock, dir)).toEqual([expect.stringContaining('sha256 mismatch')]);
    expect(reads).toHaveLength(2);
    expect(fs.existsSync(mark)).toBe(false);
  });
  it('with full reads every file, and a damaged one loses its mark', async () => {
    const { dir, lock, file, mark } = await one();
    const time = new Date(1_700_000_000_000);
    fs.utimesSync(file, time, time);
    await verifyRaw(lock, dir);
    expect(await verifyRaw(lock, dir, { full: true })).toEqual([]);
    expect(reads).toHaveLength(2);
    damageUnseen(file);
    expect(await verifyRaw(lock, dir)).toEqual([]);
    expect(reads).toHaveLength(2);
    const damaged = [expect.stringContaining('sha256 mismatch')];
    expect(await verifyRaw(lock, dir, { full: true })).toEqual(damaged);
    expect(fs.existsSync(mark)).toBe(false);
    expect(await verifyRaw(lock, dir)).toEqual(damaged);
  });
  it('reads files kept by name each time', async () => {
    const { dir, lock, name, file } = await one();
    fs.renameSync(file, path.join(dir, name));
    for (let run = 0; run < 2; run++)
      expect(await verifyRaw(lock, dir, { byName: true })).toEqual([]);
    expect(reads).toEqual([name, name]);
    expect(fs.readdirSync(dir)).not.toContain('.checked');
  });
  it('goes on without a mark when none can be written', async () => {
    const { dir, lock } = await one();
    fs.writeFileSync(path.join(dir, '.checked'), 'no folder');
    for (let run = 0; run < 2; run++) expect(await verifyRaw(lock, dir)).toEqual([]);
    expect(reads).toHaveLength(2);
  });
  it('takes a mark it cannot parse for none', async () => {
    const { dir, lock, mark } = await one();
    await verifyRaw(lock, dir);
    for (const text of ['{"size":', 'null', '']) {
      fs.writeFileSync(mark, text);
      reads.length = 0;
      expect(await verifyRaw(lock, dir)).toEqual([]);
      expect(reads).toHaveLength(1);
    }
    await verifyRaw(lock, dir);
    expect(reads).toHaveLength(1);
  });
});

describe('isCommittedLock', () => {
  it('names the committed lock by real path, a symlink to it included', () => {
    const repo = setup();
    fs.mkdirSync(path.join(repo, 'pipeline'));
    const committed = path.join(repo, 'pipeline', 'sources.lock.json');
    fs.writeFileSync(committed, '{"sources":[]}\n');
    const link = path.join(setup(), 'linked.lock.json');
    fs.symlinkSync(committed, link);
    const copy = path.join(setup(), 'copy.lock.json');
    fs.copyFileSync(committed, copy);
    expect(isCommittedLock(committed, repo)).toBe(true);
    expect(
      isCommittedLock(path.join(repo, 'pipeline', '..', 'pipeline', 'sources.lock.json'), repo)
    ).toBe(true);
    expect(isCommittedLock(link, repo)).toBe(true);
    expect(isCommittedLock(copy, repo)).toBe(false);
    expect(isCommittedLock(path.join(repo, 'absent.lock.json'), repo)).toBe(false);
  });
});
