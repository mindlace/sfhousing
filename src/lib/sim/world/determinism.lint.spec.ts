import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const ROOT = process.cwd();

it('rejects Math.exp, Math.log and ** under src/lib/sim/world', () => {
  // The linter reads files only, and its config names folders from where the config is.
  const dir = mkdtempSync(join(tmpdir(), 'sfh-determinism-'));
  try {
    const config = JSON.parse(readFileSync(join(ROOT, '.oxlintrc.json'), 'utf8')) as {
      overrides: { jsPlugins?: string[] }[];
    };
    // The browser tests' plugin is a package, which is not in this folder.
    config.overrides = config.overrides.filter((o) => !o.jsPlugins);
    writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify(config));
    cpSync(join(ROOT, 'scripts/lint'), join(dir, 'scripts/lint'), { recursive: true });
    mkdirSync(join(dir, 'src/lib/sim/world'), { recursive: true });
    const probe = 'export const a = Math.exp(1) + Math.log(2) + 2 ** 3;\n';
    writeFileSync(join(dir, 'src/lib/sim/world/probe.ts'), probe);
    const rsvelte = join(ROOT, 'node_modules/.bin/rsvelte');
    const { stdout, stderr } = spawnSync(rsvelte, ['lint', '-f', 'json', 'src'], {
      cwd: dir,
      encoding: 'utf8'
    });
    expect(stderr).toBe('');
    const codes = (JSON.parse(stdout) as { diagnostics: { code: string }[] }).diagnostics.map(
      (d) => d.code
    );
    expect(codes.sort()).toEqual([
      'determinism(no-power)',
      'eslint(no-restricted-properties)',
      'eslint(no-restricted-properties)'
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
