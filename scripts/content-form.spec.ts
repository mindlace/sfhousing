import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { fileNames, manifestFiles, parseManifest } from '../src/lib/data/manifest';
import { decodeOptionPayload, optionTableProblem } from '../src/lib/data/option-table';
import { decodePolicyPayload } from '../src/lib/data/policy-codec';
import { decodeScenarioPayload } from '../src/lib/data/scenario-codec';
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

  it('keeps what the files hold and drops the version they name', () => {
    const inflated = (name: string) => inflateRawSync(bodyOf(`scenarios/fzp/${name}`));
    const original = (name: string) =>
      inflateRawSync(readFileSync(join(FIXTURE, 'scenarios/fzp', name)));

    const parcels = decodeScenarioPayload(inflated('parcels.bin'));
    const named = decodeScenarioPayload(original('parcels.bin'));
    expect(parcels).toEqual({ ...named, datasetVersion: null });
    expect(decodePolicyPayload(inflated('policy.bin'), parcels)).toEqual({
      ...decodePolicyPayload(original('policy.bin'), named),
      datasetVersion: null
    });
    const options = decodeOptionPayload(inflated('options.bin'));
    expect(optionTableProblem(options, parcels)).toBeNull();
    expect({ ...options, idsHash: null }).toEqual({
      ...decodeOptionPayload(original('options.bin')),
      datasetVersion: null
    });
    for (const { cellId } of readable.chunks) {
      const { datasetVersion, ...rest } = JSON.parse(
        readFileSync(join(FIXTURE, `parcels/${cellId}.json`), 'utf8')
      );
      expect(datasetVersion).toBe('fixture-0');
      expect(JSON.parse(bodyOf(`parcels/${cellId}.json`).toString('utf8'))).toEqual(rest);
    }
  });
});
