import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEAVY, LIGHT } from '../lib/command';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

describe('pipeline cli', () => {
  it('an unknown command such as lesscars-cnns gets the usage, naming no lesscars command, and exit 2', () => {
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(REPO_ROOT, 'pipeline/cli.ts'), 'lesscars-cnns'],
      { encoding: 'utf8', cwd: REPO_ROOT }
    );
    expect(r.status).toBe(2);
    expect(r.stderr.startsWith('Usage:')).toBe(true);
    expect(r.stderr).not.toContain('lesscars');
  });
  // `version` changes nothing should this ever fail; the other commands start long work.
  it('--help prints what the command takes, and does not run it', () => {
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(REPO_ROOT, 'pipeline/cli.ts'), 'version', '--help'],
      { encoding: 'utf8', cwd: REPO_ROOT }
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('[--check [<origin>]');
    expect(r.stdout).not.toMatch(/^\d{4}-\d{2}-\d{2}-/m);
  });
  it('every command is listed as heavy or as light, and only the commands', () => {
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', join(REPO_ROOT, 'pipeline/cli.ts'), '--help'],
      { encoding: 'utf8', cwd: REPO_ROOT }
    );
    const names = [...r.stdout.matchAll(/^ {2}(\S+)/gm)].map((m) => m[1]);
    expect(names).toContain('version');
    expect([...Object.keys(HEAVY), ...LIGHT].sort()).toEqual(names.sort());
  });

  // A grant in the environment: no line here may ask chreode's scheduler for a turn.
  const cli = (line: string) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', join(REPO_ROOT, 'pipeline/cli.ts'), ...line.split(' ')],
      { encoding: 'utf8', cwd: REPO_ROOT, env: { ...process.env, CHREODE_GRANT: 'test' } }
    );

  it.each([
    ['build --forse', 2, '--forse'],
    ['all --forse', 2, '--forse'],
    ['checks', 2, 'usage: checks <datasetVersion>'],
    ['checks v --json', 2, 'usage: checks <datasetVersion>'],
    ['boxes --probe', 1, '--probe needs building ids: --probe <bid,bid,…> or --probe @file'],
    ['ground --jobs 0', 2, '--jobs wants a positive integer'],
    ['decks --jobs x', 2, '--jobs wants a positive integer'],
    ['towers chek 123', 2, 'Usage: npm run pipeline -- towers'],
    ['towers check', 2, 'Usage: npm run pipeline -- towers'],
    ['towers score --forse', 2, 'score does not take --forse']
  ])('%s is refused with its own words and code %i', (line, code, words) => {
    const r = cli(line);
    expect(r.status).toBe(code);
    expect(r.stderr).toContain(words);
  });
});
