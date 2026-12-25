import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fileNames, manifestFiles, parseManifest } from '../src/lib/data/manifest';
import { dataKey } from '../src/lib/server/data/key';
import { addressFiles, fontNames } from '../pipeline/lib/content-address';
import { toContentForm, withContentUrls } from './content-form';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const raw = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const readable = parseManifest(raw);

let form: Awaited<ReturnType<typeof toContentForm>>;
beforeAll(async () => {
  form = await toContentForm(FIXTURE, 'fixture-1');
});

/** The body stored for a readable name. */
function bodyOf(name: string): Buffer {
  const file = manifestFiles(form.manifest).find((f) => f.name === name);
  const stored = form.files.find((f) => f.key === file?.url.slice(1));
  if (!stored) throw new Error(`no body for ${name}`);
  return Buffer.from(stored.body);
}

describe('withContentUrls', () => {
  it("keeps the mark of an older dataset's split roads", async () => {
    const lesscars = { plan: '/data/fixture-0/scenarios/lesscars/plan.json' };
    const older = { ...raw, scenarios: { ...raw.scenarios, lesscars } };
    expect(parseManifest(older).splitRoads).toBe(true);
    const fonts = await addressFiles(FIXTURE, fontNames(FIXTURE));
    const moved = JSON.stringify(withContentUrls(older, 'fixture-0', fonts));
    const m = parseManifest(JSON.parse(moved));
    expect(m.splitRoads).toBe(true);
    expect(m.glyphs).toMatch(/^\/data\/files\//);
    expect(parseManifest(withContentUrls(raw, 'fixture-0', fonts)).splitRoads).toBeUndefined();
  });
});

describe('toContentForm', () => {
  it('leaves out the files a desktop drops in a folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-form-spec-'));
    try {
      cpSync(FIXTURE, dir, { recursive: true });
      writeFileSync(join(dir, 'fonts/.DS_Store'), 'x');
      expect((await toContentForm(dir, 'fixture-1')).manifest).toEqual(form.manifest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the same files as the folder, every one by content', () => {
    expect(form.manifest.datasetVersion).toBe('fixture-1');
    expect([...fileNames(form.manifest).values()]).toEqual([...fileNames(readable).values()]);
    for (const { url } of manifestFiles(form.manifest)) expect(url).toMatch(/^\/data\/files\//);
  });

  it('stores each body under its hash, at a key the data route serves', () => {
    for (const { key, body } of form.files) {
      const [, first, ...rest] = key.split('/');
      expect(dataKey(first, rest.join('/'))).toBe(key);
      const hash = /^data\/files\/([0-9a-f]{64})\.[a-z]+$/.exec(key)?.[1];
      if (hash) expect(createHash('sha256').update(body).digest('hex')).toBe(hash);
    }
  });

  it('stores the fonts, their licence and, last, the manifest', () => {
    const keys = form.files.map((f) => f.key);
    const fonts = form.manifest.glyphs.slice(1).replace('/{fontstack}/{range}.pbf', '');
    for (const path of ['NotoSans-Regular/0-255.pbf', 'NotoSans-Italic/0-255.pbf', 'OFL.txt'])
      expect(keys).toContain(`${fonts}/${path}`);
    expect(keys.at(-1)).toBe('data/fixture-1/manifest.json');
    const stored = JSON.parse(Buffer.from(form.files.at(-1)!.body).toString('utf8'));
    expect(parseManifest(stored)).toEqual(form.manifest);
  });

  it("stores the folder's own bytes", () => {
    for (const { name } of manifestFiles(readable).filter((f) => f.key !== 'glyphs'))
      expect(bodyOf(name).equals(readFileSync(join(FIXTURE, name))), name).toBe(true);
  });
});
