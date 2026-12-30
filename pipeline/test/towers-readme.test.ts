// The examples in pipeline/towers/README.md, which a modeler copies from: each is read as it stands.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isFields } from '../lib/towers/items/form';
import { parseShapeFile, TOWERS_DIR } from '../lib/towers/shape';

const readme = readFileSync(join(TOWERS_DIR, 'README.md'), 'utf8');

/** The `json` blocks of a section, each with a name to be told by. */
function examplesOf(heading: string): [name: string, text: string][] {
  const section = readme.split(/^## /m).find((text) => text.startsWith(`${heading}\n`));
  if (!section) throw new Error(`the README has no section ${heading}`);
  return [...section.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map(([, text], i) => [
    `${heading}, example ${i + 1}`,
    text
  ]);
}

/** A block may be a key with its value or a few items, which are no JSON by themselves. */
function valueOf(text: string): unknown {
  for (const whole of [text, `{${text}}`, `[${text}]`])
    try {
      return JSON.parse(whole);
    } catch {
      // the next way to read it
    }
  throw new Error(`is no JSON: ${text}`);
}

/** A house for the items that stand on a wall or on the floors. */
const HOUSE = {
  floors: { from: 0, ground: 4, height: 3, count: 4 },
  body: { name: 'body', box: [0, 0, 0, 10, 10, 13] }
};

/** A file about the example: the example itself, or one with it as its `shape` or on the house. */
function fileAbout(example: unknown): object {
  if (isFields(example) && 'format' in example) return example;
  const shape =
    isFields(example) && 'shape' in example
      ? example.shape
      : { floors: HOUSE.floors, solids: [HOUSE.body, example].flat() };
  return {
    format: 'sfh-shape/3',
    bid: 'a',
    lots: ['0001'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [52815.284, 28415.071], angle: 44.9 },
    pastFootprintM: 0,
    shape
  };
}

const EXAMPLES = ['The file', 'Solids', 'Items'].map(examplesOf);

describe('the README of the shape files', () => {
  it('has examples in each section about the format', () => {
    expect(EXAMPLES.map((ofSection) => ofSection.length)).not.toContain(0);
  });

  it.each(EXAMPLES.flat())('has examples that are read: %s', (name, text) => {
    const { format, shape } = parseShapeFile(JSON.stringify(fileAbout(valueOf(text))), name);
    expect(format).toBe('sfh-shape/3');
    expect(shape.solids.length).toBeGreaterThan(0);
  });
});
