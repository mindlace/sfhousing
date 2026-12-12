import { describe, expect, it } from 'vitest';
import { BuildError } from '../../pipeline/lib/build-error';
import { fixtureInput } from '../test/fixture';
import { pagesOf } from './pages';

describe('pagesOf', () => {
  it('keeps each row with the file it came from', () => {
    const input = fixtureInput('datasf-unit-completions', [
      { name: 'p0.json', body: '[{"a":1},{"a":2}]' },
      { name: 'p1.json', body: '[{"a":3}]' }
    ]);
    const pages = pagesOf(input.entry!, input.rawDir);
    expect(pages.map((p) => p.rows.length)).toEqual([2, 1]);
    expect(pages[0].file).toBe(input.entry!.files[0].sha256);
    expect(pages[1].file).toBe(input.entry!.files[1].sha256);
    expect(pages[1].rows).toEqual([{ a: 3 }]);
  });

  it('throws BuildError on a page that is not a JSON array', () => {
    const input = fixtureInput('datasf-unit-completions', [{ name: 'p0.json', body: '{"a":1}' }]);
    expect(() => pagesOf(input.entry!, input.rawDir)).toThrow(BuildError);
  });
});
