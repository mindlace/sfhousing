import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { boxesLockProblem, BOXES_ID } from '../lib/lidar/artifact';
import { sharedCache } from '../lib/cache-root';
import { ROOFER_VERSION_TEXT, readRooferPin, rooferInstallDir } from '../lib/roofs/roofer';
import { LIDAR_PROJECT, LIDAR_VENV } from '../lib/lidar/python';
import { readLock, writeLock, type Lock } from '../lib/lock';
import { doctor, lidarSyncHint, reportDoctor, type DoctorCheck } from '../steps/doctor';
import { MINI } from './helpers';

const fakeRun = (outputs: Record<string, string>) => async (cmd: string, args: string[]) => {
  const key = [cmd, ...args].join(' ');
  if (!(key in outputs)) return { stdout: '', stderr: 'not found', code: 127 };
  return { stdout: outputs[key], stderr: '', code: 0 };
};

const PROBE = [
  'uv run --project',
  LIDAR_PROJECT,
  '--frozen python -c import laspy, lazrs, numpy, scipy, pyproj, PIL'
].join(' ');

describe('doctor', () => {
  it('passes with pinned tools, accepting brew version when pmtiles prints dev', async () => {
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      // The mini lock and its current artifacts: the live lock's may go stale.
      lockPath: join(MINI, 'sources.lock.json'),
      fixture: true,
      cache: sharedCache(mkdtempSync(join(tmpdir(), 'sfh-doctor-roofer-'))),
      rooferTarget: 'darwin-arm64',
      which: async (c) => `/opt/homebrew/bin/${c}`,
      run: fakeRun({
        'tippecanoe --version': 'tippecanoe v2.79.0\n',
        'pmtiles version': 'pmtiles dev, commit none, built at unknown\n',
        'brew list --versions pmtiles': 'pmtiles 1.31.2\n',
        'npx wrangler --version': '4.114.0\n',
        'uv --version': 'uv 0.7.13\n',
        'cargo --version': 'cargo 1.100.1 (3acc79c0c 2026-11-05)\n',
        [PROBE]: ''
      })
    });
    expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['roofer']);
    expect(checks.find((c) => c.name === 'boxes-lock')).toMatchObject({
      ok: true,
      found: 'building-boxes current'
    });
    expect(checks.find((c) => c.name === 'uv')).toMatchObject({ ok: true, optional: true });
    expect(checks.find((c) => c.name === 'lidar-python')).toMatchObject({
      ok: true,
      optional: true
    });
    // the basemap is a byte copy: nothing needs node:sqlite
    expect(checks.some((c) => c.name === 'node:sqlite')).toBe(false);
  });

  it('fails with an install hint when tippecanoe is missing or the wrong version', async () => {
    const checks = await doctor({
      nodeVersion: 'v24.24.0',
      which: async (c) => (c === 'tippecanoe' ? null : `/bin/${c}`),
      run: fakeRun({ 'pmtiles version': 'pmtiles 1.30.0', 'npx wrangler --version': '4' })
    });
    const failed = Object.fromEntries(checks.filter((c) => !c.ok).map((c) => [c.name, c.hint]));
    expect(failed.node).toMatch(/Node 26/);
    expect(failed.tippecanoe).toMatch(/brew install tippecanoe/);
    expect(failed.pmtiles).toMatch(/brew install pmtiles/);
  });

  it('flags a missing uv as an optional failure', async () => {
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      which: async (c) => (c === 'uv' ? null : `/bin/${c}`),
      run: fakeRun({})
    });
    expect(checks.find((c) => c.name === 'uv')).toEqual({
      name: 'uv',
      ok: false,
      optional: true,
      hint: 'brew install uv (only for fetch --only usgs-lidar-sf)'
    });
    expect(checks.find((c) => c.name === 'lidar-python')).toBeUndefined();
  });

  it('flags a missing roofer as an optional failure with its install hint', async () => {
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      which: async (c) => `/bin/${c}`,
      run: fakeRun({}),
      cache: sharedCache(mkdtempSync(join(tmpdir(), 'sfh-doctor-roofer-'))),
      rooferTarget: 'darwin-arm64'
    });
    expect(checks.find((c) => c.name === 'roofer')).toEqual({
      name: 'roofer',
      ok: false,
      optional: true,
      hint: 'npm run pipeline -- roofer-install (only for npm run pipeline -- roofs)'
    });
  });

  it('probes an installed roofer from a cwd outside the process cwd', async () => {
    const cache = sharedCache(mkdtempSync(join(tmpdir(), 'sfh-doctor-roofer-')));
    const dir = rooferInstallDir(cache, 'darwin-arm64');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'receipt.json'),
      JSON.stringify({ sha256: readRooferPin().platforms['darwin-arm64'].sha256 })
    );
    const cwds: (string | undefined)[] = [];
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      which: async (c) => `/bin/${c}`,
      run: async (cmd, _args, opts) => {
        if (cmd.startsWith(dir)) cwds.push(opts?.cwd);
        return {
          stdout: cmd.startsWith(dir) ? `${ROOFER_VERSION_TEXT}\n` : '',
          stderr: '',
          code: 0
        };
      },
      cache,
      rooferTarget: 'darwin-arm64'
    });
    expect(checks.find((c) => c.name === 'roofer')).toMatchObject({ ok: true });
    expect(cwds).toHaveLength(1);
    expect(cwds[0]).toBeTruthy();
    expect(cwds[0]).not.toBe(process.cwd());
    expect(cwds[0]).not.toContain(process.cwd());
  });

  it('fails an installed roofer whose receipt is not the pinned sha256', async () => {
    const cache = sharedCache(mkdtempSync(join(tmpdir(), 'sfh-doctor-roofer-')));
    const dir = rooferInstallDir(cache, 'darwin-arm64');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ sha256: 'abc' }));
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      which: async (c) => `/bin/${c}`,
      run: fakeRun({}),
      cache,
      rooferTarget: 'darwin-arm64'
    });
    expect(checks.find((c) => c.name === 'roofer')).toMatchObject({
      ok: false,
      optional: true,
      found: expect.stringContaining('sha256')
    });
  });

  it('flags a failed import probe as an optional lidar-python failure', async () => {
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      which: async (c) => `/bin/${c}`,
      run: async (cmd: string, args: string[]) => {
        const key = [cmd, ...args].join(' ');
        if (key === 'uv --version') return { stdout: 'uv 0.7.13\n', stderr: '', code: 0 };
        if (key === PROBE) return { stdout: '', stderr: 'No module named laspy', code: 1 };
        return { stdout: '', stderr: 'not found', code: 127 };
      }
    });
    expect(checks.find((c) => c.name === 'lidar-python')).toMatchObject({
      name: 'lidar-python',
      ok: false,
      optional: true,
      hint: lidarSyncHint()
    });
    // Absolute: uv resolves a relative UV_PROJECT_ENVIRONMENT against the project, not the cwd.
    expect(lidarSyncHint()).toBe(
      `UV_PROJECT_ENVIRONMENT=${LIDAR_VENV} uv sync --project ${LIDAR_PROJECT} --frozen` +
        ' (needs network once)'
    );
    expect(LIDAR_VENV).toMatch(/^\/.*\/pipeline\/\.cache\/lidar-venv$/);
  });
});

describe('doctor rust', () => {
  const HINT =
    'install rustup (https://rustup.rs), then run cargo --version in rust/ (only for scripts/assay)';
  const check = async (cargo: { stdout: string; code: number } | null) => {
    const cwds: (string | undefined)[] = [];
    const checks = await doctor({
      nodeVersion: 'v26.15.0',
      which: async (c) => (c === 'cargo' && !cargo ? null : `/bin/${c}`),
      run: async (cmd, args, opts) => {
        if (cmd !== 'cargo' || !cargo) return { stdout: '', stderr: 'not found', code: 127 };
        expect(args).toEqual(['--version']);
        cwds.push(opts?.cwd);
        return { ...cargo, stderr: '' };
      }
    });
    return { rust: checks.find((c) => c.name === 'rust'), cwds };
  };

  it('is ok with the pinned cargo, asked for in rust/', async () => {
    const { rust, cwds } = await check({
      stdout: 'cargo 1.100.1 (3acc79c0c 2026-11-05)\n',
      code: 0
    });
    expect(rust).toEqual({
      name: 'rust',
      ok: true,
      optional: true,
      found: 'cargo 1.100.1 (3acc79c0c 2026-11-05)',
      hint: undefined
    });
    // rust-toolchain.toml, which pins it, holds only there
    expect(cwds).toEqual([resolve('rust')]);
  });

  it('warns of another version', async () => {
    const { rust } = await check({ stdout: 'cargo 1.100.10 (abc 2027-01-01)\n', code: 0 });
    expect(rust).toEqual({
      name: 'rust',
      ok: false,
      optional: true,
      found: 'cargo 1.100.10 (abc 2027-01-01)',
      hint: HINT
    });
  });

  it('warns when cargo is absent', async () => {
    const { rust, cwds } = await check(null);
    expect(rust).toEqual({ name: 'rust', ok: false, optional: true, hint: HINT });
    expect(cwds).toEqual([]);
  });
});

describe('doctor boxes-lock', () => {
  const fixed = { nodeVersion: 'v26.15.0', which: async () => null, run: fakeRun({}) };
  const miniLock = (): Lock => {
    const l = readLock('pipeline/test/fixtures/mini/sources.lock.json');
    return { sources: l.sources.filter((s) => s.id !== BOXES_ID) };
  };
  const tmpLock = (lock: Lock): string => {
    const p = join(mkdtempSync(join(tmpdir(), 'sfh-doctor-')), 'sources.lock.json');
    writeLock(p, lock);
    return p;
  };

  it('is ok without a lock or without a building-boxes entry', async () => {
    const none = await doctor({ ...fixed, lockPath: join(tmpdir(), 'sfh-no-such-lock.json') });
    expect(none.find((c) => c.name === 'boxes-lock')).toMatchObject({ ok: true });
    const bare = await doctor({ ...fixed, lockPath: tmpLock(miniLock()) });
    const check = bare.find((c) => c.name === 'boxes-lock');
    expect(check).toMatchObject({ ok: true });
    expect(check?.optional).toBeUndefined();
  });

  it('is a required failure carrying the boxesLockProblem message when stale', async () => {
    const lock = miniLock();
    lock.sources.push({
      id: BOXES_ID,
      files: [],
      retrievedAt: '2026-10-10T00:00:00.000Z',
      upstreamVersion:
        'boxes/3 code=aaaaaaaaaaaa config=aaaaaaaaaaaa building-outlines=aaaaaaaaaaaa ' +
        'overture-buildings=aaaaaaaaaaaa ' +
        'overture-building-parts=- usgs-lidar-sf=- datasf-parcels=- datasf-streets=- ' +
        'datasf-neighborhoods=-',
      rowCount: 0,
      license: 'ODbL-1.0',
      homepage: 'https://www.usgs.gov/3d-elevation-program'
    });
    const problem = boxesLockProblem(lock);
    expect(problem).toMatch(/npm run pipeline -- boxes/);
    const checks = await doctor({ ...fixed, lockPath: tmpLock(lock) });
    const check = checks.find((c) => c.name === 'boxes-lock');
    expect(check).toMatchObject({ ok: false, hint: problem });
    expect(check?.optional).toBeUndefined();
    expect(reportDoctor([check!], () => {})).toBe(1);
  });
});

describe('reportDoctor', () => {
  const ok: DoctorCheck = { name: 'node', ok: true, found: 'v26.15.0' };

  it('exits 0 and prints warnings when only optional checks fail', () => {
    const lines: string[] = [];
    const code = reportDoctor(
      [ok, { name: 'uv', ok: false, optional: true, hint: 'brew install uv' }],
      (l) => lines.push(l)
    );
    expect(code).toBe(0);
    expect(lines).toEqual(['OK   node  v26.15.0', 'WARN uv  -> brew install uv']);
  });

  it('exits 1 when a required check fails', () => {
    const lines: string[] = [];
    const code = reportDoctor([ok, { name: 'tippecanoe', ok: false, hint: 'brew' }], (l) =>
      lines.push(l)
    );
    expect(code).toBe(1);
    expect(lines[1]).toBe('FAIL tippecanoe  -> brew');
  });
});
