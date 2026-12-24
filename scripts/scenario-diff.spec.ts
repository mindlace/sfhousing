import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STAGING_ORIGIN } from '../pipeline/config';
import { addressFiles } from '../pipeline/lib/content-address';
import { parseManifest } from '../src/lib/data/manifest';
import { withContentUrls } from './content-form';
import { parseScenarioDiffArgs, scenarioDiff } from './scenario-diff';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const FILES = [
  'calibration.json',
  'car-zones.json',
  'cars.bin',
  'options.bin',
  'parcels.bin',
  'policy.bin',
  'projects.json'
];
const HERE = '2026-12-21-aaaaaaaa';
const THERE = '2026-12-20-bbbbbbbb';
const SCENARIOS = 'scenarios/fzp';

let work: string;
let here: string;
let there: string;
let out: string[];
let err: string[];

const inflated = (path: string): Buffer => inflateRawSync(readFileSync(path));

/** fixture-0's manifest and scenario files under `version`, every mention of it replaced. */
function copyAs(version: string): string {
  const dir = join(work, version);
  cpSync(join(FIXTURE, SCENARIOS), join(dir, SCENARIOS), { recursive: true });
  const swap = (b: Buffer): Buffer =>
    Buffer.from(b.toString('latin1').replaceAll('fixture-0', version), 'latin1');
  writeFileSync(join(dir, 'manifest.json'), swap(readFileSync(join(FIXTURE, 'manifest.json'))));
  for (const name of FILES) {
    const path = join(dir, SCENARIOS, name);
    writeFileSync(
      path,
      name.endsWith('.bin') ? deflateRawSync(swap(inflated(path))) : swap(readFileSync(path))
    );
  }
  return dir;
}

/** Serves THERE's folder at the origin's data route. */
const served = async (url: string): Promise<Response> => {
  const prefix = `https://origin.test/data/${THERE}/`;
  if (!url.startsWith(prefix)) return new Response(null, { status: 404 });
  try {
    return new Response(new Uint8Array(readFileSync(join(there, url.slice(prefix.length)))));
  } catch {
    return new Response(null, { status: 404 });
  }
};

const run = (argv: string[] = [here, '--against', THERE, '--from', 'https://origin.test/']) =>
  scenarioDiff(argv, served);

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'sfh-scenario-diff-'));
  here = copyAs(HERE);
  there = copyAs(THERE);
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line));
  vi.spyOn(console, 'error').mockImplementation((line: string) => void err.push(line));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

describe('scenarioDiff', () => {
  it('exits 0 when the files differ in their version only', async () => {
    expect(await run()).toBe(0);
    expect(out).toEqual(FILES.map((f) => `same     ${f}`));
  });

  it('reads a published dataset whose files are stored by content', async () => {
    const m = parseManifest(JSON.parse(readFileSync(join(there, 'manifest.json'), 'utf8')));
    const addressed = await addressFiles(
      there,
      FILES.map((f) => `${SCENARIOS}/${f}`)
    );
    const manifest = JSON.stringify(withContentUrls(m, THERE, addressed));
    const nameOf = new Map(addressed.map((f) => [`https://origin.test${f.url}`, f.name]));
    const get = async (url: string): Promise<Response> => {
      if (url === `https://origin.test/data/${THERE}/manifest.json`) return new Response(manifest);
      const name = nameOf.get(url);
      return name === undefined
        ? new Response(null, { status: 404 })
        : new Response(new Uint8Array(readFileSync(join(there, name))));
    };
    const argv = [here, '--against', THERE, '--from', 'https://origin.test'];
    expect(await scenarioDiff(argv, get)).toBe(0);
    expect(out).toEqual(FILES.map((f) => `same     ${f}`));
  });

  it('takes a bin deflated another way as the same', async () => {
    const path = join(here, SCENARIOS, 'parcels.bin');
    const before = readFileSync(path);
    writeFileSync(path, deflateRawSync(inflated(path), { level: 1 }));
    expect(readFileSync(path).equals(before)).toBe(false);
    expect(await run()).toBe(0);
  });

  it('exits 1 naming calibration.json when one number changed', async () => {
    const path = join(here, SCENARIOS, 'calibration.json');
    const text = readFileSync(path, 'utf8');
    const changed = text.replace(/\d(?=\D*$)/, (d) => String((Number(d) + 1) % 10));
    expect(changed).not.toBe(text);
    writeFileSync(path, changed);
    expect(await run()).toBe(1);
    expect(out.filter((l) => !l.startsWith('same'))).toEqual([
      expect.stringMatching(/^differs {2}calibration\.json {2}first at byte \d+, /)
    ]);
  });

  it('exits 1 naming parcels.bin when one inflated byte changed', async () => {
    const path = join(here, SCENARIOS, 'parcels.bin');
    const bytes = inflated(path);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(path, deflateRawSync(bytes));
    expect(await run()).toBe(1);
    expect(out.filter((l) => !l.startsWith('same'))).toEqual([
      expect.stringMatching(/^differs {2}parcels\.bin {2}first at byte /)
    ]);
  });

  it('exits 1 naming a file only one manifest has', async () => {
    const path = join(there, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    delete manifest.scenarios.fzp.cars;
    delete manifest.scenarios.fzp.carZones;
    writeFileSync(path, JSON.stringify(manifest));
    expect(await run()).toBe(1);
    expect(out.filter((l) => !l.startsWith('same'))).toEqual([
      `only in ${HERE}  car-zones.json`,
      `only in ${HERE}  cars.bin`
    ]);
  });

  it('exits 2 when a named file cannot be read, or the version is not there', async () => {
    rmSync(join(there, SCENARIOS, 'cars.bin'));
    expect(await run()).toBe(2);
    expect(err.join('\n')).toMatch(/cars\.bin.*404/);
    expect(await run([join(work, 'none'), '--against', THERE])).toBe(2);
    expect(out).toEqual([]);
  });

  it('exits 2 when neither side has a scenario file', async () => {
    for (const dir of [here, there]) {
      const path = join(dir, 'manifest.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      delete manifest.scenarios;
      writeFileSync(path, JSON.stringify(manifest));
    }
    expect(await run()).toBe(2);
    expect(err.join('\n')).toContain('no scenario files');
  });
});

describe('parseScenarioDiffArgs', () => {
  it('takes the folder and the version, staging the default origin', () => {
    expect(parseScenarioDiffArgs(['d', '--against', THERE])).toEqual({
      dir: 'd',
      version: THERE,
      origin: STAGING_ORIGIN
    });
    expect(parseScenarioDiffArgs(['--from', 'https://o', '--against', THERE, 'd'])).toEqual({
      dir: 'd',
      version: THERE,
      origin: 'https://o'
    });
  });

  it.each([
    [[]],
    [['d']],
    [['--against', THERE]],
    [['d', '--against']],
    [['d', '--against', 'nope!']],
    [['d', 'e', '--against', THERE]],
    [['d', '--against', THERE, '--json']]
  ])('refuses %j', (argv) => {
    expect(parseScenarioDiffArgs(argv)).toBeNull();
  });
});
