import { describe, expect, it } from 'vitest';
import { listDay } from '../../lib/affordable-records/list-day';
import { cityListDay } from '../../lib/affordable-records/read';
import type { Lock, LockEntry } from '../../lib/lock';

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

const entry = (o: Partial<LockEntry> = {}): LockEntry => ({
  id: 'datasf-mohcd-pipeline',
  files: [],
  retrievedAt: '2026-11-30T05:01:36.421Z',
  upstreamVersion: 'Thu, 21 May 2026 20:57:40 GMT',
  rowCount: 0,
  license: 'PDDL',
  homepage: 'https://data.sf.gov',
  ...o
});

describe('listDay', () => {
  it('is the UTC day of an upstreamVersion that is a date', () => {
    expect(listDay(entry())).toBe(day('2026-05-21'));
    // Late in the day in GMT is still that UTC day.
    expect(listDay(entry({ upstreamVersion: 'Fri, 22 May 2026 23:59:59 GMT' }))).toBe(
      day('2026-05-22')
    );
  });

  it('is the retrieval day where upstreamVersion is not a date', () => {
    expect(listDay(entry({ upstreamVersion: 'fixture' }))).toBe(day('2026-11-30'));
    expect(listDay(entry({ upstreamVersion: 'unknown' }))).toBe(day('2026-11-30'));
    expect(listDay(entry({ upstreamVersion: '"abc123-4"' }))).toBe(day('2026-11-30'));
  });

  it('fails naming the entry when neither reads as a date', () => {
    expect(() => listDay(entry({ upstreamVersion: 'fixture', retrievedAt: 'soon' }))).toThrow(
      /datasf-mohcd-pipeline/
    );
  });
});

describe('cityListDay', () => {
  it('is the earlier of the two City lists’ days', () => {
    const lock: Lock = {
      sources: [
        entry(),
        entry({ id: 'datasf-mohcd-portfolio', upstreamVersion: 'Wed, 20 May 2026 10:00:00 GMT' })
      ]
    };
    expect(cityListDay(lock)).toBe(day('2026-05-20'));
  });

  it('fails naming the list the lock lacks', () => {
    expect(() => cityListDay({ sources: [entry()] })).toThrow(/datasf-mohcd-portfolio/);
  });
});
