import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { folderKey } from './cli';
import {
  keyFolders,
  loadLocal,
  parseUploadArgs,
  upload,
  uploadCommand,
  uploadPlan,
  type Sender
} from './load';

const FIXTURES = join(import.meta.dirname, '../../src/lib/history/fixtures');
const HISTORY = readFileSync(join(FIXTURES, 'hand.json'));
const PANEL = readFileSync(join(FIXTURES, 'hand-panel.json'));

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'history-load-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const KEY = folderKey([
  { path: 'history.json', bytes: HISTORY },
  { path: 'panel/0.json', bytes: PANEL }
]);

/** A built folder as the build writes it: `<out>/<key>/`, the served files and the report. */
function builtFolder(): { out: string; dir: string } {
  const out = tempDir();
  const dir = join(out, KEY);
  mkdirSync(join(dir, 'panel'), { recursive: true });
  writeFileSync(join(dir, 'history.json'), HISTORY);
  writeFileSync(join(dir, 'panel', '0.json'), PANEL);
  writeFileSync(join(dir, 'report.md'), '# report\n');
  // A report being replaced, left behind: dot names are never read.
  writeFileSync(join(dir, '.report.md-123'), 'partial');
  return { out, dir };
}

/** A sender whose every call fails the test. */
const refusingSender = (): Sender => ({
  head: () => {
    throw new Error('head was called');
  },
  put: () => {
    throw new Error('put was called');
  }
});

describe('loadLocal', () => {
  it('loadLocal puts every file under history/<key>/', () => {
    const { dir } = builtFolder();
    const cacheDir = join(tempDir(), 'cache');
    mkdirSync(cacheDir);
    const puts: [string, string][] = [];
    loadLocal(dir, KEY, { put: (r2Key, file) => puts.push([r2Key, file]), cacheDir });
    expect(puts).toEqual([
      [`history/${KEY}/panel/0.json`, join(dir, 'panel', '0.json')],
      [`history/${KEY}/history.json`, join(dir, 'history.json')]
    ]);
    // The local worker's cache of responses is dropped, so a reload is served fresh.
    expect(() => readFileSync(cacheDir)).toThrow();
  });

  it('refuses a folder whose files do not give its name as the key', () => {
    const { out, dir } = builtFolder();
    const other = join(out, 'fedcba9876543210');
    cpSync(dir, other, { recursive: true });
    expect(() => loadLocal(other, 'fedcba9876543210', { put: () => {} })).toThrow(/key/);
    writeFileSync(join(dir, 'panel', '0.json'), '{}');
    expect(() => loadLocal(dir, KEY, { put: () => {} })).toThrow(/key/);
  });

  it('refuses a folder that lacks a bucket the file names, or holds a file it does not know', () => {
    const { dir } = builtFolder();
    rmSync(join(dir, 'panel', '0.json'));
    expect(() => loadLocal(dir, KEY, { put: () => {} })).toThrow(/panel\/0\.json/);
    const second = builtFolder();
    writeFileSync(join(second.dir, 'notes.txt'), 'x');
    expect(() => loadLocal(second.dir, KEY, { put: () => {} })).toThrow(/notes\.txt/);
  });

  it('keyFolders takes a key folder, or the key folders in a folder, skipping dot-folders', () => {
    const { out, dir } = builtFolder();
    expect(keyFolders(dir)).toEqual([dir]);
    mkdirSync(join(out, `.${KEY}-abc`));
    expect(keyFolders(out)).toEqual([dir]);
    mkdirSync(join(out, 'stray'));
    expect(() => keyFolders(out)).toThrow(/stray/);
  });
});

describe('upload', () => {
  it('uploadPlan lists the served files, history.json last', () => {
    const { dir } = builtFolder();
    expect(uploadPlan(dir, KEY)).toEqual([
      { r2Key: `history/${KEY}/panel/0.json`, bytes: PANEL.length },
      { r2Key: `history/${KEY}/history.json`, bytes: HISTORY.length }
    ]);
  });

  it('upload without --really-upload lists the keys and calls put not once', async () => {
    const { dir } = builtFolder();
    const result = await upload(dir, KEY, { reallyUpload: false, ...refusingSender() });
    expect(result).toEqual({ sent: [] });
  });

  it('upload refuses a key already published', async () => {
    const { dir } = builtFolder();
    const asked: string[] = [];
    await expect(
      upload(dir, KEY, {
        reallyUpload: true,
        head: async (k) => {
          asked.push(k);
          return true;
        },
        put: () => {
          throw new Error('put was called');
        }
      })
    ).rejects.toThrow(/already published/);
    expect(asked).toEqual([`history/${KEY}/history.json`]);
  });

  it('a rerun after an upload cut short finishes it, history.json last', async () => {
    const { dir } = builtFolder();
    const stored = new Map<string, Uint8Array>();
    let fail = true;
    const sender: Sender = {
      head: async (k) => stored.has(k),
      put: async (k, bytes) => {
        if (fail && k.endsWith('history.json')) throw new Error('cut short');
        stored.set(k, bytes);
      }
    };
    await expect(upload(dir, KEY, { reallyUpload: true, ...sender })).rejects.toThrow(/cut/);
    expect([...stored.keys()]).toEqual([`history/${KEY}/panel/0.json`]);
    fail = false;
    const result = await upload(dir, KEY, { reallyUpload: true, ...sender });
    expect(result.sent).toEqual([`history/${KEY}/panel/0.json`, `history/${KEY}/history.json`]);
    expect(Buffer.from(stored.get(`history/${KEY}/history.json`)!).equals(HISTORY)).toBe(true);
  });

  it('the cli without --really-upload sends nothing', async () => {
    const { dir } = builtFolder();
    const lines: string[] = [];
    let made = 0;
    const code = await uploadCommand([dir], {
      sender: () => {
        made++;
        return refusingSender();
      },
      log: (line) => lines.push(line)
    });
    expect(code).toBe(0);
    expect(made).toBe(0);
    expect(lines.join('\n')).toContain(`history/${KEY}/history.json`);
    expect(lines.join('\n')).toMatch(/nothing was sent/i);
  });

  it('the cli has no default that sets reallyUpload', async () => {
    expect(parseUploadArgs(['/some/dir'])).toEqual({ dir: '/some/dir', reallyUpload: false });
    expect(parseUploadArgs(['/some/dir', '--really-upload'])).toEqual({
      dir: '/some/dir',
      reallyUpload: true
    });
    for (const argv of [
      ['/some/dir', '--really-upload=true'],
      ['/some/dir', '--really'],
      ['/some/dir', '-y'],
      [],
      ['/a', '/b']
    ])
      expect(parseUploadArgs(argv)).toHaveProperty('error');
    // Nothing but the flag turns it on: neither file reads the environment.
    for (const file of ['load.ts', 'cli.ts']) {
      const text = readFileSync(join(import.meta.dirname, file), 'utf8');
      expect(text).not.toMatch(/process\.env/);
      expect(text).not.toMatch(/reallyUpload\s*[:=]\s*true/);
    }
  });
});
