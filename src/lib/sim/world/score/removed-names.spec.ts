import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOTS = ['src', 'scripts'];
const NAMES = [
  /displaced/i,
  /perAddedHome/,
  /DISPLACEMENT_RANGE/,
  /\blapsed\b/,
  /\bshut\b/,
  /closedPools|closedLines/
];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (/\.(ts|svelte)$/.test(entry.name) && !/\.(spec|test)\.ts$/.test(entry.name))
      yield path;
  }
}

describe('removed money names', () => {
  it('no source file names displaced, perAddedHome, DISPLACEMENT_RANGE, lapsed, shut or closed pools', () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(process.cwd(), root))) {
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (NAMES.some((re) => re.test(line)))
              hits.push(`${file.slice(process.cwd().length + 1)}:${i + 1}`);
          });
      }
    }
    expect(hits).toEqual([]);
  });
});
