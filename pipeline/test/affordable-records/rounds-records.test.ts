import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRoundsFile } from '../../enrichment/rounds-schema';

const ROUNDS = resolve(import.meta.dirname, '../../enrichment/rounds.json');
const RECORDS = '/tmp/affordable-records.json';

const rounds = () => parseRoundsFile(JSON.parse(readFileSync(ROUNDS, 'utf8')), ROUNDS);
const named = () =>
  rounds()
    .cityCalls.flatMap((c) => c.sites)
    .map((s) => s.record)
    .filter((r): r is string => r !== null);

describe("City call sites' records", () => {
  it('parses, and every non-null record is an AFF: id, none held twice', () => {
    const ids = named();
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).toMatch(/^AFF:/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.skipIf(!existsSync(RECORDS))("every non-null record is one of the live build's ids", () => {
    const live = new Set(
      (JSON.parse(readFileSync(RECORDS, 'utf8')) as { id: string }[]).map((r) => r.id)
    );
    for (const id of named()) expect(live.has(id)).toBe(true);
  });
});
