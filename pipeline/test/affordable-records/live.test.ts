import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildError } from '../../lib/build-error';
import {
  joinLines,
  m3Recount,
  main,
  newestLiveProjects,
  parseArgs
} from '../../lib/affordable-records/live';
import type { AffordableRecord, AffordableRecordsReport } from '../../lib/affordable-records/types';

const PROJECTS = 'scenarios/fzp/projects.json';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'live-'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function projectsFile(version: string, ids: string[]): string {
  const p = join(dir, version, PROJECTS);
  mkdirSync(join(dir, version, 'scenarios/fzp'), { recursive: true });
  writeFileSync(p, JSON.stringify({ projects: ids.map((id) => ({ id })) }));
  return p;
}

describe('parseArgs', () => {
  it('takes each known flag once with a value', () => {
    expect(parseArgs([])).toEqual({});
    expect(parseArgs(['--projects', 'p.json', '--out', 'o.json'])).toEqual({
      projects: 'p.json',
      out: 'o.json'
    });
  });

  it('refuses a positional argument, an unknown flag, a missing value or a repeat', () => {
    expect(parseArgs(['extra'])).toBeNull();
    expect(parseArgs(['--out', 'o.json', 'extra'])).toBeNull();
    expect(parseArgs(['--out', 'o.json', 'a', 'b'])).toBeNull();
    expect(parseArgs(['--bogus', 'x'])).toBeNull();
    expect(parseArgs(['--out'])).toBeNull();
    expect(parseArgs(['--out', '--projects'])).toBeNull();
    expect(parseArgs(['--out', 'a', '--out', 'b'])).toBeNull();
  });
});

describe('main', () => {
  const ok = () => ['done'];

  it('exits 2 on bad arguments without running the check', () => {
    const run = vi.fn(ok);
    expect(main(['stray'], run, dir)).toBe(2);
    expect(run).not.toHaveBeenCalled();
  });

  it('exits 2 with no live build, a missing projects file or an unreadable one', () => {
    expect(main([], ok, dir)).toBe(2);
    expect(main(['--projects', join(dir, 'none.json')], ok, dir)).toBe(2);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{"projects": 1}');
    expect(main(['--projects', bad], ok, dir)).toBe(2);
  });

  it('runs on the newest live build, AFF: projects left out, and exits 0', () => {
    projectsFile('fixture-0', ['F']);
    const live = projectsFile('2026-01-01-aaaa', ['BP:1', 'AFF:2020-001']);
    const run = vi.fn(ok);
    expect(main(['--out', join(dir, 'o.json')], run, dir)).toBe(0);
    expect(run).toHaveBeenCalledWith([{ id: 'BP:1' }], live, join(dir, 'o.json'));
  });

  it('exits 1 on a BuildError and on any other failure of the check', () => {
    const p = projectsFile('v', []);
    const buildError = () => {
      throw new BuildError('MOHCD entry joins no record; add a link');
    };
    const typeError = () => {
      throw new TypeError('x is undefined');
    };
    expect(main(['--projects', p], buildError, dir)).toBe(1);
    expect(console.error).toHaveBeenCalledWith('MOHCD entry joins no record; add a link');
    expect(main(['--projects', p], typeError, dir)).toBe(1);
  });
});

describe('newestLiveProjects', () => {
  it('is null with no build and never a fixture build', () => {
    expect(newestLiveProjects(join(dir, 'none'))).toBeNull();
    projectsFile('fixture-0', []);
    expect(newestLiveProjects(dir)).toBeNull();
  });
});

const record = (o: Partial<AffordableRecord>): AffordableRecord =>
  ({
    id: 'AFF:1',
    name: 'One',
    cityCapital: null,
    inFlightId: null,
    sources: [],
    ...o
  }) as AffordableRecord;
const report = (byName: string[]): AffordableRecordsReport =>
  ({
    joinedByName: byName.map((id) => ({ id, name: '', reportHomes: [], listHomes: null }))
  }) as unknown as AffordableRecordsReport;

describe('joinLines', () => {
  it('labels a seed, a link, a name and a lot or address join', () => {
    const r = record({
      id: 'AFF:2020-001',
      name: '1 Main',
      inFlightId: 'BP:1',
      sources: [
        { dataset: 'datasf-mohcd-pipeline', id: '2020-001' },
        { dataset: 'mohcd-reports', id: 'r p. 1: One Main' },
        { dataset: 'mohcd-reports', id: 'r p. 2: 1 Main' },
        { dataset: 'mohcd-reports', id: 'r p. 3: 1 Main St' },
        { dataset: 'ctcac-list-of-projects', id: 'CA-2019-001' }
      ]
    });
    const names = new Map([
      ['r p. 1: One Main', 'One Main'],
      ['r p. 2: 1 Main', '1 Main'],
      ['r p. 3: 1 Main St', '1 Main St']
    ]);
    const links = [
      { a: 'mohcd:One Main', b: 'AFF:2020-001', reason: 'r' },
      { a: 'state:CA-19-001', b: 'AFF:2020-001', reason: 'r' },
      { a: 'AFF:2020-001', b: 'project:BP:1', reason: 'r' }
    ];
    const [line] = joinLines([r], report(['AFF:2020-001']), links, names);
    expect(line).toBe(
      'AFF:2020-001 1 Main: in flight BP:1 (a project link names one); City pipeline 2020-001 (seed); ' +
        "MOHCD r p. 1: One Main 'One Main' (link); MOHCD r p. 2: 1 Main '1 Main' (name); " +
        "MOHCD r p. 3: 1 Main St '1 Main St' (lot or address); ctcac-list-of-projects CA-2019-001 (link)"
    );
  });
});

describe('m3Recount', () => {
  it('counts City-backed records whose staff reports carry HCD, AHSC or MHP money', () => {
    const staff = (id: string) => [{ dataset: 'staff-reports', id }];
    const records = [
      record({ id: 'A', cityCapital: true, sources: staff('CA-1') }),
      record({ id: 'B', cityCapital: true, sources: staff('CA-2') }),
      record({ id: 'C', cityCapital: true, sources: staff('CA-3') }),
      record({ id: 'D', cityCapital: false, sources: staff('CA-1') })
    ];
    const sources = new Map([
      ['CA-1', [{ name: 'HCD - MHP', dollars: 1, note: null }]],
      ['CA-2', [{ name: 'Tax credit equity', dollars: 1, note: 'AHSC loan' }]],
      ['CA-3', [{ name: 'MOHCD', dollars: 1, note: 'not schcd' }]]
    ]);
    expect(m3Recount(records, sources)).toEqual({ backed: 3, withState: 2 });
  });
});
