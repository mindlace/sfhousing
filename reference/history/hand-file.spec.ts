import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readHandFile } from './hand-file';

const root = mkdtempSync(join(tmpdir(), 'hand-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const entry = z.strictObject({ thing: z.string().min(1) });
const read = (text?: string) => {
  if (text !== undefined) writeFileSync(join(root, 'hand.json'), text);
  return readHandFile(root, 'hand.json', 'permits', entry, (c) => c.thing);
};

describe('readHandFile', () => {
  it('gives the entries, none while the file is absent, and names what is wrong', () => {
    expect(read()).toEqual([]);
    expect(read('{"permits":[{"thing":"a"},{"thing":"b"}]}')).toHaveLength(2);
    expect(() => read('{')).toThrow(/^hand\.json: not JSON/);
    expect(() => read('{"permits":[{"thing":""}]}')).toThrow(/^hand\.json: permits\.0\.thing: /);
    expect(() => read('{"permits":[{"thing":"a"},{"thing":"a"}]}')).toThrow(
      'hand.json: a is read twice'
    );
  });
});
