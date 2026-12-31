/** Every question of the sizes, as the step and its key need them. */
import { CASE_OF_WORK } from './case-of-work';
import { FIGURES } from './figures';
import { unanswered, type SizesJob, type SizesQuestion } from './question';
import { ROOMS } from './rooms';
import { SAME_FLOOR } from './same-floor';
import { WHOLE_BUILDING } from './whole-building';

type At = { repoRoot: string; dataDir: string };

const entry = <J extends SizesJob>(q: SizesQuestion<J>) => ({
  name: q.name,
  table: q.table,
  /** How many of its requests have no answer. */
  left: (at: At): number => unanswered(q, at)
});

export const QUESTIONS = [
  entry(CASE_OF_WORK),
  entry(SAME_FLOOR),
  entry(FIGURES),
  entry(ROOMS),
  entry(WHOLE_BUILDING)
];

/** What is still to be asked, a line a question with the command that asks it. */
export const questionsLeft = (at: At): string[] =>
  QUESTIONS.flatMap(({ name, left }) => {
    const n = left(at);
    return n === 0
      ? []
      : [
          `sizes ${name}: ${n} with no answer; run ` +
            `jev with-key -- npx tsx reference/cli.ts sizes ${name} ask`
        ];
  });
