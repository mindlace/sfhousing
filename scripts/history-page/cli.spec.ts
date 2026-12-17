import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseHistoryFile, parsePanelBucket } from '../../src/lib/history/file';
import {
  buildHistory,
  folderKey,
  HAND_FIXTURE,
  handFixture,
  parseBuildArgs,
  writeHandFixture
} from './cli';
import { datasetFiles } from './dataset';
import { eventItem, figureItem, testInput, thingItem } from './test-input';

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'history-cli-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const handInput = () =>
  testInput({
    items: [
      // Delivered before the survey, alone on a tile lot: the survey's shape.
      thingItem('permit:201401010001', 'building', { lots: '3512002', state: 'delivered' }),
      eventItem('permit:201401010001', 'permit-issued', '2014-01-01'),
      figureItem('permit:201401010001', 'permit-issued', 'homesPermitted', 8),
      figureItem('permit:201401010001', 'permit-issued', 'stories', 4),
      eventItem('permit:201401010001', 'first-certificate', '2016-03-01'),
      // Delivered after it: the generator's.
      thingItem('permit:202101010002', 'building', { lots: '3512015', state: 'delivered' }),
      eventItem('permit:202101010002', 'permit-issued', '2021-01-01'),
      figureItem('permit:202101010002', 'permit-issued', 'homesPermitted', 24),
      figureItem('permit:202101010002', 'permit-issued', 'stories', 6),
      eventItem('permit:202101010002', 'first-certificate', '2024-05-01'),
      // A demolition on a lot with no building.
      thingItem('permit:201001010003', 'demolition', { lots: '3512013' }),
      eventItem('permit:201001010003', 'permit-completed', '2010-06-01'),
      figureItem('permit:201001010003', 'permit-completed', 'homesRemoved', 2)
    ],
    addresses: { 'permit:201401010001': '1 Test St', 'permit:202101010002': '2 Test St' }
  });

describe('the build command', () => {
  it('folderKey is the same for the same served files, and leaves the report out', () => {
    const text = (t: string) => new TextEncoder().encode(t);
    const files = [
      { path: 'panel/0.json', bytes: text('{"p":0}') },
      { path: 'history.json', bytes: text('{"record":1}') }
    ];
    const key = folderKey(files);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    const listing = `${sha(files[1].bytes)}  history.json\n${sha(files[0].bytes)}  panel/0.json\n`;
    expect(key).toBe(sha(text(listing)).slice(0, 16));
    // The order given does not matter; the report is not served and does not count.
    expect(folderKey([files[1], files[0], { path: 'report.md', bytes: text('x') }])).toBe(key);
    // A panel alone changes the key.
    expect(folderKey([files[1], { path: 'panel/0.json', bytes: text('{"p":1}') }])).not.toBe(key);
  });

  it('parseBuildArgs reads the flags and refuses the rest', () => {
    expect(parseBuildArgs(['--dataset', 'a', '--out', 'b', '--version', 'v'])).toEqual({
      dataset: resolve('a'),
      out: resolve('b'),
      version: 'v'
    });
    expect(parseBuildArgs(['--from', 'https://x.test'])).toMatchObject({ from: 'https://x.test' });
    expect(parseBuildArgs(['--from', 'o', '--dataset', 'd'])).toEqual({
      error: '--from and --dataset cannot both be given'
    });
    expect(parseBuildArgs(['--out'])).toEqual({ error: '--out needs a value' });
    expect(parseBuildArgs(['--out', '--from'])).toEqual({ error: '--out needs a value' });
    expect(parseBuildArgs(['--really-upload'])).toEqual({
      error: 'unknown argument --really-upload'
    });
  });

  it('writes a whole folder by renaming, takes the same folder again, refuses another', async () => {
    const dataset = await datasetFiles('fixture-0', {
      dir: 'e2e/fixtures/data/fixture-0',
      cache: tempDir()
    });
    const out = tempDir();
    const built = await buildHistory({
      input: handInput(),
      recordDate: '2026-12-04',
      campus: [],
      outlives: [],
      dataset,
      out
    });
    // Only the key's folder: no temporary folder is left beside it.
    expect(readdirSync(out)).toEqual([built.key]);
    const again = await buildHistory({
      input: handInput(),
      recordDate: '2026-12-04',
      campus: [],
      outlives: [],
      dataset,
      out
    });
    expect(again.key).toBe(built.key);
    expect(readdirSync(out)).toEqual([built.key]);
    // Another report beside the same served files: a success, and the report is replaced.
    const report = readFileSync(join(out, built.key, 'report.md'), 'utf8');
    writeFileSync(join(out, built.key, 'report.md'), 'an older report');
    await buildHistory({
      input: handInput(),
      recordDate: '2026-12-04',
      campus: [],
      outlives: [],
      dataset,
      out
    });
    expect(readFileSync(join(out, built.key, 'report.md'), 'utf8')).toBe(report);
    expect(readdirSync(out)).toEqual([built.key]);
    // A served file that differs under the same key: an error, and nothing is changed.
    writeFileSync(join(out, built.key, 'history.json'), 'changed');
    await expect(
      buildHistory({
        input: handInput(),
        recordDate: '2026-12-04',
        campus: [],
        outlives: [],
        dataset,
        out
      })
    ).rejects.toThrow(/differs/);
    expect(readFileSync(join(out, built.key, 'history.json'), 'utf8')).toBe('changed');
    expect(readdirSync(out)).toEqual([built.key]);
  });

  it('build writes history.json, the panel buckets and the report, deterministically', async () => {
    const dataset = await datasetFiles('fixture-0', {
      dir: 'e2e/fixtures/data/fixture-0',
      cache: tempDir()
    });
    const runs: { out: string; built: Awaited<ReturnType<typeof buildHistory>> }[] = [];
    for (let i = 0; i < 2; i++) {
      const out = tempDir();
      runs.push({
        out,
        built: await buildHistory({
          input: handInput(),
          recordDate: '2026-12-04',
          campus: [],
          outlives: [],
          dataset,
          out
        })
      });
    }
    const [first, second] = runs;
    expect(second.built.key).toBe(first.built.key);
    const folder = (run: (typeof runs)[number]) => join(run.out, run.built.key);
    const files = (run: (typeof runs)[number]) =>
      readdirSync(folder(run), { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => join(d.parentPath, d.name).slice(folder(run).length + 1))
        .sort();
    expect(files(first)).toEqual(files(second));
    expect(files(first)).toContain('history.json');
    expect(files(first)).toContain('report.md');
    expect(files(first).filter((f) => f.startsWith('panel/')).length).toBeGreaterThan(0);
    for (const f of files(first))
      expect(readFileSync(join(folder(second), f))).toEqual(readFileSync(join(folder(first), f)));

    const bytes = readFileSync(join(folder(first), 'history.json'));
    expect(
      folderKey(
        files(first)
          .filter((f) => f !== 'report.md')
          .map((f) => ({ path: f, bytes: readFileSync(join(folder(first), f)) }))
      )
    ).toBe(first.built.key);
    const file = parseHistoryFile(JSON.parse(bytes.toString('utf8')));
    expect(file.shapes.datasetVersion).toBe('fixture-0');
    expect(file.shapes.buildings['permit:201401010001'].by).toBe('survey');
    expect(file.shapes.buildings['permit:202101010002'].by).toBe('generator');
    expect(Object.keys(file.shapes.lots).sort()).toEqual(['3512002', '3512013', '3512015']);
    for (const f of files(first).filter((name) => name.startsWith('panel/')))
      parsePanelBucket(JSON.parse(readFileSync(join(folder(first), f), 'utf8')));
    const report = readFileSync(join(folder(first), 'report.md'), 'utf8');
    expect(report).toContain('## Shapes');
    expect(report).toContain('## Shapes beside the survey');
    expect(first.built.files.map((f) => f.path)).toContain('history.json');
    expect(first.built.files.every((f) => f.gzipBytes > 0 && f.bytes > 0)).toBe(true);
  });
});

describe("the browser tests' fixture", () => {
  it('is the hand-built file as it stands: run `cli.ts fixture` after editing it', () => {
    const { key, files } = handFixture();
    expect(readdirSync(HAND_FIXTURE.out).filter((name) => !name.startsWith('.'))).toEqual([key]);
    const dir = join(HAND_FIXTURE.out, key);
    expect(readdirSync(dir, { recursive: true }).map(String).sort()).toEqual([
      'history.json',
      'panel',
      'panel/0.json'
    ]);
    for (const f of files) expect(new Uint8Array(readFileSync(join(dir, f.path)))).toEqual(f.bytes);
    const file = parseHistoryFile(JSON.parse(readFileSync(join(dir, 'history.json'), 'utf8')));
    expect(file.shapes.datasetVersion).toBe('fixture-0');
  });

  it("writes the key's folder and removes any other", () => {
    const out = tempDir();
    const stale = join(out, '0123456789abcdef');
    mkdirSync(stale);
    writeFileSync(join(stale, 'history.json'), '{}');
    const key = writeHandFixture({ ...HAND_FIXTURE, out });
    expect(key).toBe(handFixture().key);
    expect(readdirSync(out)).toEqual([key]);
    expect(readFileSync(join(out, key, 'panel', '0.json'))).toEqual(
      readFileSync(HAND_FIXTURE.panel)
    );
    // Again: the same folder, nothing else.
    expect(writeHandFixture({ ...HAND_FIXTURE, out })).toBe(key);
    expect(readdirSync(out)).toEqual([key]);
  });
});
