import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAP_TOOL_VERSIONS } from '../config/map';
import { build, toolProblem } from '../steps/build';
import type { ToolDeps } from '../steps/doctor';
import { MINI } from './helpers';

/** A machine whose tippecanoe prints `version`, or that has none. */
function machine(version: string | null): ToolDeps & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    which: async (cmd) => (version === null ? null : `/bin/${cmd}`),
    run: async (cmd, args) => {
      asked.push([cmd, ...args].join(' '));
      return { stdout: '', stderr: `${version}\n`, code: 0 };
    }
  };
}
const PIN = MAP_TOOL_VERSIONS.tippecanoe;

describe('the tools the map is built with', () => {
  it('takes the pinned tippecanoe', async () => {
    const pinned = machine(`tippecanoe v${PIN}`);
    expect(await toolProblem(pinned)).toBeNull();
    expect(pinned.asked).toEqual(['tippecanoe --version']);
  });

  it('refuses another version, naming both, and a machine with none', async () => {
    const other = await toolProblem(machine('tippecanoe v2.80.0'));
    expect(other).toContain('tippecanoe v2.80.0');
    expect(other).toContain(PIN);
    const none = await toolProblem(machine(null));
    expect(none).toContain('no tippecanoe');
    expect(none).toContain(PIN);
  });

  it('asks nothing when no tiles are made', async () => {
    const other = machine('tippecanoe v2.80.0');
    expect(await toolProblem(other, true)).toBeNull();
    expect(other.asked).toEqual([]);
  });

  it('stops a build before it writes anything', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'sfh-tools-'));
    const run = build({
      lockPath: join(MINI, 'sources.lock.json'),
      rawDir: join(MINI, 'raw'),
      rawByName: true,
      outRoot,
      derivedRoot: join(outRoot, 'derived'),
      datasetVersion: 'fixture-0',
      tools: machine('tippecanoe v2.80.0')
    });
    await expect(run).rejects.toThrow(/tippecanoe v2\.80\.0.*2\.79\.0/);
    expect(readdirSync(outRoot)).toEqual([]);
  });
});
