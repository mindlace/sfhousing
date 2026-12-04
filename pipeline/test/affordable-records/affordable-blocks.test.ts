// project-records spec, records into projects (ruling project-records-14): a mixed phase's
// affordable blocks' homes, summed by site.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMultiphase } from '../../enrichment/schema';
import { affordableBlockHomesOf } from '../../project-records/multiphase';

describe('affordableBlockHomesOf', () => {
  const live = parseMultiphase(
    JSON.parse(readFileSync('pipeline/enrichment/multiphase.json', 'utf8'))
  );
  const site = (label: RegExp) => {
    const e = live.projects.find((p) => label.test(p.label));
    if (!e) throw new Error(`no entry ${label}`);
    return e;
  };

  it("sums the affordable blocks' homes of the unmarked remaining phases by site", () => {
    expect(affordableBlockHomesOf(site(/Potrero/))).toBe(575);
    expect(affordableBlockHomesOf(site(/Sunnydale/))).toBe(427);
  });

  it('counts nothing on a site whose mixed phases are written as two rows', () => {
    expect(
      live.projects
        .filter((p) => !/Potrero|Sunnydale/.test(p.label))
        .map((p) => affordableBlockHomesOf(p))
        .every((n) => n === 0)
    ).toBe(true);
  });

  it('counts only remaining phases', () => {
    const e = structuredClone(site(/Potrero/));
    for (const ph of e.phases) if (ph.affordableBlockHomes !== undefined) ph.status = 'built';
    expect(affordableBlockHomesOf(e)).toBe(0);
  });
});
