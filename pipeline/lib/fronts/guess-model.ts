// The fitted guess model in the repository (pipeline/fronts/guess-model.json): what `fronts` guesses
// from. Only `fronts --refit` writes it, so an unread house keeps its guess while the readings, the
// data or its neighbours change. What Python reads of it is described in
// pipeline/fronts-model/fronts_model/model.py; `fitted`, added here, says what it was made of.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GuessNumbers } from './report.js';

export const GUESS_MODEL = path.join(import.meta.dirname, '..', '..', 'fronts', 'guess-model.json');

const REFIT = 'run npm run pipeline -- fronts --refit';

export interface Fitted {
  /** The day of the fit, YYYY-MM-DD. */
  on: string;
  /** The sha256 of the photo readings' file (`readingsHash`). */
  readings: string;
  /** The locked sources the houses were made of, as `FrontsInputs.sources`. */
  sources: Record<string, string>;
  /** How the guesses did with each block hidden in turn. */
  numbers: GuessNumbers;
}

/** The file's text is hashed as it is. */
export const readingsHash = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/** What the model of `file` was made of, or why there is none. */
export function readFitted(file: string): Fitted | { problem: string } {
  if (!existsSync(file)) return { problem: `no guess model at ${file}: ${REFIT}` };
  try {
    const { fitted } = JSON.parse(readFileSync(file, 'utf8')) as { fitted?: Fitted };
    if (fitted?.numbers) return fitted;
  } catch {
    // said below
  }
  return { problem: `${file} is no guess model: ${REFIT}` };
}

interface Classifier {
  trees: unknown[];
}
type ModelParts = Record<string, unknown> & {
  types: Classifier;
  fields: Record<string, Classifier>;
};

const block = (lines: string[], [open, close]: string): string =>
  lines.length ? `${open}\n${lines.join(',\n')}\n${close}` : `${open}${close}`;
const entries = (o: object, text: (v: unknown) => string): string =>
  block(
    Object.entries(o).map(([key, v]) => `${JSON.stringify(key)}: ${text(v)}`),
    '{}'
  );
const classifier = (c: unknown): string => {
  const { trees } = c as Classifier;
  return entries(c as Classifier, (v) =>
    v === trees
      ? block(
          trees.map((tree) => JSON.stringify(tree)),
          '[]'
        )
      : JSON.stringify(v)
  );
};

/** The model as the repository has it: a line a tree, so that a change of one shows as one. */
export function modelText(fitted: Fitted, model: ModelParts): string {
  const text = entries({ schema: model.schema, fitted, ...model }, (v) =>
    v === model.types
      ? classifier(v)
      : v === model.fields
        ? entries(model.fields, classifier)
        : JSON.stringify(v)
  );
  return `${text}\n`;
}

/** Puts the model that Python wrote to `from` in the repository, at `to`. */
export function writeGuessModel(to: string, from: string, fitted: Fitted): void {
  writeFileSync(to, modelText(fitted, JSON.parse(readFileSync(from, 'utf8')) as ModelParts));
}

/** What to say when the readings are not those of the fit; null when they are. */
export const newerReadings = (fitted: Fitted, readings: string): string | null =>
  fitted.readings === readings
    ? null
    : `the photo readings are newer than the guess model of ${fitted.on}: the houses they read have ` +
      `them, the guesses of the others wait for npm run pipeline -- fronts --refit`;
