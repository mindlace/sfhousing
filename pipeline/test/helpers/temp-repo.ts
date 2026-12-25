import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Lock } from '../../lib/lock';

export const lock = (): Lock => ({
  sources: [
    {
      id: 'datasf-parcels',
      files: [
        {
          url: 'https://data.sf.gov/a',
          sha256: 'a'.repeat(64),
          bytes: 10,
          archiveKey: `sources/${'a'.repeat(64)}.geojson`,
          name: 'page-000.geojson'
        }
      ],
      retrievedAt: '2026-10-09T23:59:00.000Z',
      upstreamVersion: 'x',
      rowCount: 1,
      license: 'PDDL-1.0',
      homepage: 'https://data.sf.gov/d/acdm-wktn'
    },
    {
      id: 'overture-buildings',
      files: [
        {
          url: 's3://o',
          sha256: 'b'.repeat(64),
          bytes: 10,
          archiveKey: `sources/${'b'.repeat(64)}.parquet`,
          name: 'buildings.parquet'
        }
      ],
      retrievedAt: '2026-10-10T00:00:01.000Z',
      upstreamVersion: '2026-09-23.1',
      rowCount: 1,
      license: 'ODbL-1.0',
      homepage: 'https://overturemaps.org'
    }
  ]
});
/** What a throwaway repo holds: the entries of the shared part, the groups and the manifest. */
const CODE: Record<string, string> = {
  'pipeline/a.ts': 'export const a = 1;\n',
  'pipeline/cli.ts': "import './steps/build';\n",
  'pipeline/steps/build.ts': "import '../groups/shared';\n",
  'pipeline/steps/upload.ts': 'export const u = 1;\n',
  'pipeline/steps/manifest.ts': "import '../../src/lib/data/b';\n",
  'pipeline/steps/options-worker.ts': 'export const w = 1;\n',
  'pipeline/groups/shared.ts': "import '../a';\n",
  'pipeline/groups/simulation.ts': "import '../sim';\n",
  'pipeline/groups/map.ts': "import '../map';\n",
  'pipeline/sim.ts': 'export const s = 1;\n',
  'pipeline/map.ts': 'export const m = 1;\n',
  'src/lib/data/b.ts': 'export const b = 2;\n',
  'src/lib/data/unused.ts': 'export const n = 3;\n'
};

/** A throwaway repo with committed code (never the real repo). */
export function tempRepo(): { dir: string; git: (...a: string[]) => void } {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-ver-'));
  const git = (...a: string[]) => {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
      cwd: dir,
      stdio: 'ignore'
    });
  };
  git('init', '-q');
  for (const [file, text] of Object.entries(CODE)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  git('add', '.');
  git('commit', '-q', '-m', 'code');
  return { dir, git };
}
export const writeLock = (dir: string): void =>
  writeFileSync(join(dir, 'pipeline/sources.lock.json'), JSON.stringify(lock()));
