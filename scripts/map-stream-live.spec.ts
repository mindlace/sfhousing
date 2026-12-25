import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../src/lib/data/manifest';
import { simInputUrls } from '../src/lib/sim/world/input/load';
import { liveFiles } from './map-stream-live';

const manifest = parseManifest(
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../e2e/fixtures/data/fixture-0/manifest.json', import.meta.url)),
      'utf8'
    )
  )
);

describe('liveFiles', () => {
  it('lists the manifest, the scenario files and every chunk with their readable names', () => {
    const files = liveFiles(manifest);
    const prefix = `/data/${manifest.datasetVersion}/`;
    const { parcels, projects, calibration, policy, options } = simInputUrls(manifest)!;
    expect(files).toEqual(
      [
        `${prefix}manifest.json`,
        ...[parcels, projects, calibration, policy!, options!],
        ...manifest.chunks.map((c) => c.url)
      ].map((url) => ({ url, name: url.slice(prefix.length) }))
    );
  });

  it('gives a file stored by content its readable name, and two files of one URL both names', () => {
    const m = structuredClone(manifest);
    const url = `/data/files/${'ab'.repeat(32)}.json`;
    for (const c of m.chunks) c.url = url;
    expect(liveFiles(m).filter((f) => f.url === url)).toEqual([
      { url, name: 'parcels/50_25.json' },
      { url, name: 'parcels/51_25.json' }
    ]);
  });

  it('throws on a chunk URL naming another version', () => {
    const bad = structuredClone(manifest);
    bad.chunks[0].url = '/data/other-version/parcels/x.json';
    expect(() => liveFiles(bad)).toThrow();
  });
});
