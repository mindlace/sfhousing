import { describe, expect, it } from 'vitest';
import { building, historyOf } from '../test/make';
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
});
