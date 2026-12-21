import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sharedCache } from '../lib/cache-root';
import {
  ensureRoofer,
  rooferArgs,
  rooferInstallDir,
  rooferPlatform,
  type RooferPin
} from '../lib/roofs/roofer';

// A boolean option reads `--[no-]name` in the help; either spelling matches it.
const HELP = readFileSync('pipeline/test/fixtures/roofer/help-1.0.0.txt', 'utf8').replaceAll(
  '[no-]',
  ''
);
const PIN = JSON.parse(readFileSync('pipeline/roofer.json', 'utf8')) as RooferPin;
const RUN = {
  pointsDir: '/p',
  footprints: '/f.geojson',
  outDir: '/o',
  complexityFactor: 0.4,
  jobs: 2
};
const tmp = () => mkdtempSync(join(tmpdir(), 'sfh-roofer-test-'));

describe('roofer', () => {
  it('maps the two pinned platforms and nothing else', () => {
    expect(rooferPlatform('darwin', 'arm64')).toBe('darwin-arm64');
    expect(rooferPlatform('linux', 'x64')).toBe('linux-x64');
    expect(rooferPlatform('darwin', 'x64')).toBeNull();
    expect(rooferPlatform('win32', 'x64')).toBeNull();
  });

  it('names only options the pinned binary has', () => {
    const args = rooferArgs(RUN);
    for (const a of args.filter((x) => x.startsWith('-') && x.length > 1))
      expect(HELP, a).toContain(a.replace(/^--no-/, '--'));
    expect(args.slice(-3)).toEqual(['/p', '/f.geojson', '/o']);
  });

  it('keeps the drawn footprint whole: no terrain clipping', () => {
    expect(rooferArgs(RUN)).toContain('--no-clip-terrain');
  });

  it('asks for LoD 1.3 and 2.2, class 1 buildings, class 2 ground, the user ground, EPSG:7131', () => {
    expect(rooferArgs(RUN)).toEqual(
      expect.arrayContaining([
        '--lod13',
        '--lod22',
        '--srs',
        'EPSG:7131',
        '--bld-class',
        '1',
        '--grnd-class',
        '2',
        '--id-attribute',
        'bid',
        '--h-terrain-attribute',
        'ground_m',
        '--h-terrain-strategy',
        'user',
        '--complexity-factor',
        '0.4',
        '--jobs',
        '2'
      ])
    );
  });

  it('refuses an archive whose sha256 differs and leaves no install', async () => {
    const cache = sharedCache(tmp());
    const fetchBytes = async () => new TextEncoder().encode('not the archive');
    await expect(
      ensureRoofer(cache, { platform: 'darwin-arm64', fetchBytes, unpack: async () => {} })
    ).rejects.toThrow(/sha256/);
    expect(existsSync(rooferInstallDir(cache, 'darwin-arm64'))).toBe(false);
  });

  it('reuses an install whose receipt matches the pin', async () => {
    const cache = sharedCache(tmp());
    const dir = rooferInstallDir(cache, 'darwin-arm64');
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(
      join(dir, 'receipt.json'),
      JSON.stringify({ sha256: PIN.platforms['darwin-arm64'].sha256 })
    );
    let calls = 0;
    const r = await ensureRoofer(cache, {
      platform: 'darwin-arm64',
      fetchBytes: async () => {
        calls++;
        return new Uint8Array();
      }
    });
    expect(calls).toBe(0);
    expect(r.bin).toBe(join(dir, 'bin/roofer'));
    expect(r.env.PROJ_DATA).toBe(join(dir, 'share/proj'));
  });

  it('installs a matching archive: unpack, executable bit, receipt', async () => {
    const cache = sharedCache(tmp());
    const bytes = new TextEncoder().encode('archive');
    const pin: RooferPin = {
      ...PIN,
      platforms: {
        ...PIN.platforms,
        'darwin-arm64': {
          url: 'https://example.invalid/r.tgz',
          bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex')
        }
      }
    };
    const r = await ensureRoofer(cache, {
      pin,
      platform: 'darwin-arm64',
      fetchBytes: async () => bytes,
      unpack: async (_archive, dir) => {
        mkdirSync(join(dir, 'bin'), { recursive: true });
        writeFileSync(join(dir, 'bin/roofer'), '#!/bin/sh\n');
      }
    });
    const dir = rooferInstallDir(cache, 'darwin-arm64', pin);
    expect(r.bin).toBe(join(dir, 'bin/roofer'));
    expect(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'))).toEqual({
      sha256: pin.platforms['darwin-arm64'].sha256
    });
    expect(r.env.GDAL_DATA).toBe(join(dir, 'share/gdal'));
  });
});

describe('roofer install races and failures', () => {
  const bytes = new TextEncoder().encode('archive');
  const pin: RooferPin = {
    ...PIN,
    platforms: {
      ...PIN.platforms,
      'darwin-arm64': {
        url: 'https://example.invalid/r.tgz',
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
    }
  };

  it('leaves an install that appeared during the download untouched', async () => {
    const cache = sharedCache(tmp());
    const dir = rooferInstallDir(cache, 'darwin-arm64', pin);
    let unpacked = 0;
    const r = await ensureRoofer(cache, {
      pin,
      platform: 'darwin-arm64',
      fetchBytes: async () => {
        mkdirSync(join(dir, 'bin'), { recursive: true });
        writeFileSync(join(dir, 'bin/roofer'), 'first');
        writeFileSync(
          join(dir, 'receipt.json'),
          JSON.stringify({ sha256: pin.platforms['darwin-arm64'].sha256 })
        );
        return bytes;
      },
      unpack: async (_archive, to) => {
        unpacked++;
        mkdirSync(join(to, 'bin'), { recursive: true });
        writeFileSync(join(to, 'bin/roofer'), 'second');
      }
    });
    expect(unpacked).toBe(1);
    expect(readFileSync(join(dir, 'bin/roofer'), 'utf8')).toBe('first');
    expect(r.bin).toBe(join(dir, 'bin/roofer'));
  });

  it('throws and leaves no install when the archive holds no executable', async () => {
    const cache = sharedCache(tmp());
    await expect(
      ensureRoofer(cache, {
        pin,
        platform: 'darwin-arm64',
        fetchBytes: async () => bytes,
        unpack: async () => {}
      })
    ).rejects.toThrow(/bin\/roofer/);
    expect(existsSync(rooferInstallDir(cache, 'darwin-arm64', pin))).toBe(false);
  });
});

describe('roofer install dir', () => {
  it('sits under tools/roofer/<version>/<platform>', () => {
    expect(rooferInstallDir(sharedCache('/c'), 'linux-x64')).toBe(
      `/c/tools/roofer/${PIN.version}/linux-x64`
    );
  });
});
