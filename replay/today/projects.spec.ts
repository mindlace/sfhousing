import { beforeAll, describe, expect, it } from 'vitest';
import { eventOf, type Thing, type UnderWay } from '../lib/form';
import { cityOf, type City } from './city';
import { dayOf } from './days';
import { lotOf, miniCity, startOf, thingOf, underWayOf } from './mini';
import { projectsOf } from './projects';

const LOT = '3512014';
const permit = (id: string, more = {}, homes?: number) =>
  thingOf('building', id, [LOT], { 'permit-filed': '2003-02-01', ...more }, { homes });

describe('the projects under way as the engine loads them', () => {
  let city: City;
  beforeAll(async () => {
    city = cityOf(startOf([lotOf(LOT)]), (await miniCity()).today.parcels, []);
  });
  const load = (...underWay: UnderWay[]) => projectsOf(startOf([lotOf(LOT)], underWay), city);

  it('loads an issued project at its stage with its days', () => {
    const planning = thingOf('planning-case', 'case:a', [LOT], {
      filed: '2001-03-01',
      entitled: '2002'
    });
    const building = permit('permit:a', { issued: '2004-06-15' });
    const { projects } = load(underWayOf('project:a', [planning, building], { 'permit:a': 12 }));
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({
      id: 'permit:a',
      parcelIds: [LOT],
      pathway: 'discretionary',
      stage: 'permitIssued',
      units: 12,
      existingUnits: 2,
      history: {
        filed: dayOf('2001-03-01'),
        // Known to its year alone: over by the last day of it.
        entitled: dayOf('2002-12-31'),
        permitFiled: dayOf('2003-02-01'),
        permitIssued: dayOf('2004-06-15')
      }
    });
  });

  it('loads a building with no Planning case on the permit alone, and one authorised as begun', () => {
    const building = permit('permit:b', { issued: '2004-06-15', authorised: '2004-06-15' });
    const [project] = load(underWayOf('project:b', [building], { 'permit:b': 3 })).projects;
    expect(project.pathway).toBe('permitOnly');
    expect(project.stage).toBe('construction');
    expect(project.history.construction).toBe(dayOf('2004-06-15'));
  });

  it('loads a Planning case with no building, and each building of a project', () => {
    const lone = thingOf('planning-case', 'case:c', [LOT], { filed: '2004-01-01' }, { homes: 9 });
    const two = [permit('permit:d1'), permit('permit:d2')];
    const { projects, loaded } = load(
      underWayOf('project:c', [lone]),
      underWayOf('project:d', two, { 'permit:d1': 4, 'permit:d2': 5 })
    );
    expect(projects.map((p) => [p.id, p.stage, p.units])).toEqual([
      ['case:c', 'filed', 9],
      ['permit:d1', 'permitFiled', 4],
      ['permit:d2', 'permitFiled', 5]
    ]);
    expect(loaded.get('case:c')).toMatchObject({ building: null, planningCase: 'case:c' });
    expect(loaded.get('permit:d2')).toMatchObject({ building: 'permit:d2', planningCase: null });
  });

  it('keeps a project whose approval is not there at its filing, as the build does', () => {
    const permitFiled = dayOf(eventOf(permit('permit:n'), 'permit-filed')!.when);
    const planning = thingOf('planning-case', 'case:n', [LOT], { filed: '2002-05-01' });
    const [project] = load(
      underWayOf('project:n', [planning, permit('permit:n')], { 'permit:n': 5 })
    ).projects;
    expect(project.stage).toBe('filed');
    expect(project.history).toEqual({ filed: dayOf('2002-05-01') });
    // One issued has been approved, whatever the case says.
    const issued = permit('permit:o', { issued: '2004-06-15' });
    const other = load(underWayOf('project:o', [planning, issued], { 'permit:o': 5 })).projects[0];
    expect(other.stage).toBe('permitIssued');
    expect(other.history.permitFiled).toBe(permitFiled);
  });

  it('counts a project as filed from its permit when that came before its case', () => {
    const planning = thingOf('planning-case', 'case:w', [LOT], { filed: '2004-09-01' });
    const [project] = load(
      underWayOf('project:w', [planning, permit('permit:w')], { 'permit:w': 5 })
    ).projects;
    const filed = eventOf(permit('permit:w'), 'permit-filed')!.when;
    expect(filed < '2004-09-01').toBe(true);
    expect(project.stage).toBe('filed');
    expect(project.history).toEqual({ filed: dayOf(filed) });
  });

  it('counts the time at a stage from the approval when the permit was filed before it', () => {
    const planning = thingOf('planning-case', 'case:p', [LOT], {
      filed: '2002-01-01',
      entitled: '2004-03-01'
    });
    const [project] = load(
      underWayOf('project:p', [planning, permit('permit:p')], { 'permit:p': 5 })
    ).projects;
    expect(project.stage).toBe('permitFiled');
    expect(project.history).toEqual({
      filed: dayOf('2002-01-01'),
      entitled: dayOf('2004-03-01'),
      permitFiled: dayOf('2004-03-01')
    });
  });

  it('takes the first approval of any case of the project', () => {
    // The case with the most homes is still open, and another was approved.
    const open = thingOf('planning-case', 'case:x1', [LOT], { filed: '2002-01-01' }, { homes: 9 });
    const approved = thingOf('planning-case', 'case:x2', [LOT], {
      filed: '2002-06-01',
      entitled: '2003-06-26'
    });
    const [project] = load(
      underWayOf('project:x', [open, approved, permit('permit:x')], { 'permit:x': 5 })
    ).projects;
    expect(project.stage).toBe('permitFiled');
    expect(project.history).toEqual({
      filed: dayOf('2002-01-01'),
      entitled: dayOf('2003-06-26'),
      permitFiled: dayOf('2003-06-26')
    });
  });

  const loneCase = (id: string, homes: number, beside: Thing[] = [], quiet = false): UnderWay => ({
    ...underWayOf(id, [
      thingOf('planning-case', id, [LOT], { filed: '2004-01-01' }, { homes }),
      ...beside
    ]),
    quiet
  });

  it('loads a Planning case with no building only when it adds a home and alters nothing', () => {
    const alteration = thingOf('alteration', 'permit:q', [LOT], { 'permit-filed': '2004-02-01' });
    // Two homes stand on the lot.
    const { projects, leftOut, quiet } = load(
      loneCase('case:q', 3),
      loneCase('case:r', 4, [], true),
      loneCase('case:s', 2),
      loneCase('case:t', 9, [alteration])
    );
    expect(projects.map((p) => p.id)).toEqual(['case:q', 'case:r']);
    expect(leftOut).toEqual({
      'no home added to those on its lots': { rows: 1, buildings: 0, homes: 2 },
      'an alteration in its project': { rows: 1, buildings: 0, homes: 9 }
    });
    expect(quiet).toEqual({ cases: 1, homes: 4 });
  });

  it('counts the Planning cases taken in on lots whose homes the start does not know', () => {
    const start = startOf([lotOf(LOT, { homes: null })], [loneCase('case:y', 3)]);
    const { projects, unknownHomes } = projectsOf(start, city);
    expect(projects.map((p) => p.id)).toEqual(['case:y']);
    expect(unknownHomes).toEqual({ cases: 1, homes: 3 });
    expect(load(loneCase('case:z', 3)).unknownHomes).toEqual({ cases: 0, homes: 0 });
  });

  it('loads no Planning case without a building when it is asked for none', () => {
    const underWay = [
      loneCase('case:u', 9),
      underWayOf('project:v', [permit('permit:v')], { 'permit:v': 5 })
    ];
    const { projects, leftOut } = projectsOf(startOf([lotOf(LOT)], underWay), city, false);
    expect(projects.map((p) => p.id)).toEqual(['permit:v']);
    expect(leftOut).toEqual({});
  });

  it('counts projects it leaves out by reason', () => {
    const elsewhere = { ...permit('permit:h'), lots: ['9999001'] };
    const lone = thingOf('planning-case', 'case:i', [LOT], { filed: '2004-01-01' });
    const { projects, leftOut } = load(
      underWayOf('project:f', [permit('permit:f')], { 'permit:f': 0 }),
      underWayOf('project:g', [permit('permit:g')], { 'permit:g': null }),
      underWayOf('project:h', [elsewhere], { 'permit:h': 6 }),
      underWayOf('project:i', [lone])
    );
    expect(projects).toEqual([]);
    expect(leftOut).toEqual({
      'no homes': { rows: 1, buildings: 1, homes: 0 },
      'no size': { rows: 2, buildings: 1, homes: 0 },
      'no lot in the start': { rows: 1, buildings: 1, homes: 6 }
    });
  });

  it('takes no home down for a project of fewer homes than stand on its lots', () => {
    const { projects, besideHomes } = load(
      underWayOf('project:k', [permit('permit:k')], { 'permit:k': 1 }),
      underWayOf('project:l', [permit('permit:l')], { 'permit:l': 2 })
    );
    // Two homes stand on the lot.
    expect(projects.map((p) => p.existingUnits)).toEqual([0, 2]);
    expect(besideHomes).toBe(1);
  });

  it('counts no home to clear where the roll already shows the new building', () => {
    const shown = startOf([lotOf(LOT, { homes: 12, yearBuilt: 2004 })]);
    const then = {
      ...city,
      parcels: { ...city.parcels, yearBuilt: city.parcels.yearBuilt.slice() }
    };
    then.parcels.yearBuilt[then.parcels.index.get(LOT)!] = 2004;
    const underWay = [underWayOf('project:j', [permit('permit:j')], { 'permit:j': 12 })];
    expect(projectsOf({ ...shown, underWay }, then).projects[0].existingUnits).toBe(0);
  });
});
