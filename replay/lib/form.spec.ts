import { describe, expect, it } from 'vitest';
import { building, historyOf } from '../test/make';
import { approval, job } from '../test/work';
import { cut, endingOf, eventOf, figureOf, finishedOf } from './form';

describe('reading a thing', () => {
  it('finds an event and a figure by name, and null for one it does not have', () => {
    const b = building({ homes: 12, events: { filed: '2006-01-02' } });
    expect(eventOf(b, 'filed')!.when).toBe('2006-01-02');
    expect(eventOf(b, 'issued')).toBeNull();
    expect(figureOf(b, 'homes')).toBe(12);
    expect(figureOf(b, 'stories')).toBeNull();
  });

  it('takes the first certificate as the finish, else the completion', () => {
    expect(
      finishedOf(building({ events: { completed: '2010-05-01', certificate: '2010-03-01' } }))!.when
    ).toBe('2010-03-01');
    expect(finishedOf(building({ events: { completed: '2010-05-01' } }))!.when).toBe('2010-05-01');
    expect(finishedOf(building({ events: { filed: '2010-05-01' } }))).toBeNull();
  });

  it('takes the earlier of withdrawn and ended as the ending', () => {
    const b = building({ events: { withdrawn: '2012-01-01', ended: '2011-01-01' } });
    expect(endingOf(b)!.name).toBe('ended');
    expect(endingOf(building({ events: { withdrawn: '2012-01-01' } }))!.name).toBe('withdrawn');
    expect(endingOf(building({ events: { filed: '2012-01-01' } }))).toBeNull();
    const mixed = building({ events: { withdrawn: '2011', ended: '2011-02-01' } });
    expect(endingOf(mixed)!.name).toBe('ended');
  });
});

describe('cut', () => {
  const names = (events: { name: string }[]) => events.map((e) => e.name);

  it('keeps an event on the last day and drops a later one and a later year', () => {
    const history = historyOf(
      [building({ events: { filed: '2025-12-31', issued: '2026-01-01', completed: '2026' } })],
      { until: '2027-12-31' }
    );
    const out = cut(history, '2025-12-31');
    expect(names(out.projects[0].things[0].events)).toEqual(['filed']);
    expect(out.until).toBe('2025-12-31');
  });

  it('drops a year that runs past the cut', () => {
    const history = historyOf([building({ events: { filed: '2004-12-31', issued: '2005' } })]);
    expect(names(cut(history, '2005-01-01').projects[0].things[0].events)).toEqual(['filed']);
    expect(names(cut(history, '2005-12-31').projects[0].things[0].events)).toEqual([
      'filed',
      'issued'
    ]);
  });

  it('drops a thing left with no event, then its empty project', () => {
    const history = historyOf([
      building({ id: 'permit:old', events: { filed: '2001-01-01' } }),
      building({ id: 'permit:new', events: { filed: '2026-01-01' } })
    ]);
    expect(cut(history, '2025-12-31').projects.map((p) => p.id)).toEqual(['permit:old']);
    expect(history.projects).toHaveLength(2);
  });

  it('cuts jobs and approvals at the day, and forgets what became of an approval later', () => {
    const taken = { when: '2006-05-01', givenBack: '2012-03-01', becameHomes: true };
    const history = historyOf([], {
      jobs: [
        job({ id: 'job:open', events: { 'permit-filed': '2009-01-01', completed: '2011-01-01' } }),
        job({ id: 'job:later', events: { 'permit-filed': '2010', completed: '2011-01-01' } })
      ],
      unsure: [
        { what: 'adds', year: 2009, chance: 0.3 },
        { what: 'adds', year: 2010, chance: 0.3 }
      ],
      officeApprovals: [
        approval({ id: 'office:taken', ...taken }),
        approval({ id: 'office:built', when: '2006-05-01', built: '2009-12-31' }),
        approval({ id: 'office:slow', when: '2006-05-01', built: '2010' }),
        approval({ id: 'office:later', when: '2010' }),
        approval({ id: 'office:in-parts', when: '2006-05-01', built: '2009', builtLast: '2012' })
      ]
    });
    const out = cut(history, '2010-06-30');
    expect(out.jobs!.map((j) => [j.id, names(j.events)])).toEqual([['job:open', ['permit-filed']]]);
    expect(out.unsure!.map((u) => u.year)).toEqual([2009]);
    expect(out.officeApprovals!.map((a) => [a.id, a.built, a.givenBack, a.becameHomes])).toEqual([
      ['office:taken', null, null, false],
      ['office:built', '2009-12-31', null, false],
      ['office:slow', null, null, false],
      ['office:in-parts', '2009', null, false]
    ]);
    // Not all of it is finished by then; the others say nothing of a last building.
    expect(out.officeApprovals!.map((a) => a.builtLast)).toEqual([
      undefined,
      undefined,
      undefined,
      null
    ]);
    expect(out.officeApprovals![0]).not.toHaveProperty('builtLast');
    expect(cut(history, '2012-12-31').officeApprovals!.at(-1)!.builtLast).toBe('2012');
    expect(cut(history, '2012-12-31').officeApprovals![0]).toMatchObject({
      givenBack: '2012-03-01',
      becameHomes: true
    });
  });

  it('gives no list that the history does not have', () => {
    const history = historyOf([building({ events: { filed: '2004-12-31' } })]);
    expect(Object.keys(cut(history, '2005-12-31')).sort()).toEqual(Object.keys(history).sort());
  });
});
