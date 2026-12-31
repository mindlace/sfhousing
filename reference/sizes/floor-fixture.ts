/** For tests of the questions about one floor: a made history with permits judged to be one job. */
import { load } from '../group/run';
import { judgmentOf, type Said } from '../group/grouping-fixture';
import { writeJudgments } from '../group/judgments';
import { groupHere } from '../history/history-repo';
import { spaceRepo, writeHistory } from '../history/space-fixture';
import type { Claim } from '../lib/claim';

type Made = NonNullable<Parameters<typeof spaceRepo>[2]>;

/** `judged`: what is said of pairs of thing keys, `<a> <b>` as the grouping proposes them. */
export function floorRepo(
  root: string,
  claims: Claim[],
  o: Made & { judged?: Record<string, Said> }
): string {
  const dataDir = spaceRepo(root, claims, o);
  if (o.judged) {
    const { input } = load(root, dataDir);
    const items = Object.entries(o.judged).map(([name, said]) => {
      const pair = input.pairs.find((p) => `${p.a} ${p.b}` === name);
      if (!pair) throw new Error(`not a candidate: ${name}`);
      return judgmentOf(pair.a, pair.b, said, input.hashOf(pair));
    });
    writeJudgments(dataDir, items);
  }
  groupHere(root, dataDir);
  writeHistory(root, dataDir);
  return dataDir;
}
