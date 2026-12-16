import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { partnerChecksSchema } from '../imagery/files';
import { readThingsManifest, thingsDir } from '../history/store';
import { readBuckets } from '../lib/store';
import { handInput, repoRoot } from '../test/fixture';
import { partnerChecksReader } from './imagery';

const dataDir = resolve(repoRoot, 'reference/data');
const file = partnerChecksSchema.parse(
  JSON.parse(readFileSync(join(repoRoot, 'reference/hand/partner-checks.json'), 'utf8'))
);

describe("the partner's verdicts against the committed history", () => {
  it('maps every partner verdict to a thing of the committed history and its lots', () => {
    const things = new Map<string, { lots: string; unmatchedLots: string }>();
    for (const item of readBuckets(
      join(thingsDir(dataDir), 'things'),
      readThingsManifest(dataDir).files.things
    ))
      things.set(item.id.slice('thing#'.length), {
        lots: item.values.lots ?? '',
        unmatchedLots: item.values.unmatchedLots ?? ''
      });
    expect(file.checks).toHaveLength(27);
    expect(new Set(file.checks.map((c) => c.thing)).size).toBe(27);
    for (const c of file.checks) {
      const t = things.get(c.thing);
      expect(t, c.thing).toBeDefined();
      expect([c.lots.join(','), c.unmatchedLots.join(',')], c.project).toEqual([
        t?.lots,
        t?.unmatchedLots
      ]);
    }
  });

  it('makes one undated site-check claim per verdict, with the check day in values', async () => {
    const r = await partnerChecksReader.read(handInput('hand-partner-checks'));
    expect(r.rows).toBe(27);
    expect(r.claims).toHaveLength(27);
    for (const [i, c] of r.claims.entries()) {
      expect(c).toMatchObject({ event: 'site-check', when: null, rawWhen: null, field: 'verdict' });
      expect(c.row.key).toBe(file.checks[i].thing);
      expect(c.values.checked).toBe(file.checks[i].checked);
      expect(c.about).toEqual({
        type: 'lot',
        id: file.checks[i].lots[0] ?? file.checks[i].unmatchedLots[0]
      });
    }
  });

  it('names no person', () => {
    expect(file.page).toBe('Construction Check, hand checks kept on a private page');
    expect(JSON.stringify(file)).not.toMatch(/owner|Jev|Ethan|mindlace/i);
  });
});
