// One placed outline for every building, from both sides, the survey and the answers.
import type { MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { Duck } from '../duck.js';
import { answerKey, seenHash, type OutlineAnswer } from './answers.js';
import { choiceInput } from './choice-input.js';
import { chooseOutlines, type ChoiceInput, type Chosen, type ChoiceReport } from './choose.js';
import { builtShare } from './ground.js';
import { windowAt, type Survey } from './kept.js';
import { applyRoofs, joined, roofsLeft, type RoofLeft } from './leftover.js';
import type { OutlineMove } from './moves.js';
import { settleOverlaps, type OverlapReport, type PlacedOutline } from './overlaps.js';
import { moveAsRead, placeOutlines, type MovesReport, type Placed } from './placing.js';
import { byText, loadShapes, sharedPairs } from './shared-ground.js';
import { extentOf, publishedOutlines, readOutlines, type Outlines } from './sources.js';

export interface Derived {
  /** What each building gets; a roof that nobody answered about is not in it. */
  outlines: PlacedOutline[];
  overture: Outlines;
  city: Outlines;
  /** With the readers' moves. */
  placed: Placed;
  /** `unused`: made too, but the outline is not drawn. */
  moves: MovesReport & { unused: OutlineMove[] };
  /** Of the program's own places, before the readers' moves. */
  input: ChoiceInput;
  choice: ChoiceReport;
  overlaps: OverlapReport;
  roofs: { left: RoofLeft[] } & Omit<ReturnType<typeof applyRoofs>, 'placed'>;
}

/** An outline of its own for each choice. */
function outlineOf(c: Chosen, placed: Placed): MultiPoly | null {
  if (c.source === 'none') return null;
  if (c.source === 'overture') return placed.overture.get(c.bid)!;
  const pieces = c.cityIds.map((id) => placed.city.get(id)!);
  return pieces.length === 1 ? pieces[0] : joined(pieces);
}

/** Pairs of Overture outlines that share over overlapMaxM2 as mapped, as `settleOverlaps` asks. */
async function mappedPairs(db: Duck, overture: Outlines): Promise<Set<string>> {
  const all = [...overture.values()].sort((a, b) => byText(a.id, b.id));
  await loadShapes(
    db,
    'dv_mapped',
    all.map((o) => o.shape)
  );
  const pairs = await sharedPairs(db, 'dv_mapped', 'dv_mapped');
  await db.run('DROP TABLE dv_mapped');
  return new Set(
    pairs
      .filter(({ m2 }) => m2 > OUTLINES.overlapMaxM2)
      .map(({ a, b }) => `${all[a].id}|${all[b].id}`)
  );
}

/**
 * The outlines whose ground the choice may lose: the City's where Overture's is kept, and every
 * one of Overture's, less those of a building that an answer takes off.
 */
export function roofSources(
  { groups, overture, city }: Pick<Placed, 'groups' | 'overture' | 'city'>,
  chosen: readonly Chosen[],
  mostShared: ChoiceInput['mostShared']
): Pick<RoofLeft, 'from' | 'under' | 'geom'>[] {
  const rowOf = new Map(chosen.map((c) => [c.bid, c]));
  return groups
    .filter((g) => g.overture.length > 0)
    .flatMap((g) => {
      const rows = g.overture.map((id) => rowOf.get(id)!);
      if (rows.some(({ why }) => why === 'answer:gone' || why === 'answer:drop')) return [];
      const cityKept = rows.some(({ source }) => source === 'overture') ? g.city : [];
      return [
        ...cityKept.map((id) => ({
          from: { city: id },
          under: mostShared(g),
          geom: city.get(id)!
        })),
        ...g.overture.map((id) => ({
          from: { overture: id },
          under: id,
          geom: overture.get(id)!
        }))
      ];
    });
}

/**
 * Reads a database where 50_clip.sql ran with the mapped outlines. `enough` is asked about the
 * number of sure buildings as soon as it is known; null when it says no. The readers' moves are
 * made once the outlines are chosen, so they change no group, no choice and no answer's key. Only
 * the three works of kept.ts are kept; the rest is made for the whole city in every run.
 */
export async function deriveOutlines(
  db: Duck,
  survey: Survey,
  answers: readonly OutlineAnswer[],
  moves: readonly OutlineMove[],
  enough: (sure: number) => boolean
): Promise<Derived | null> {
  const { overture, city } = await readOutlines(db);
  const byProgram = await placeOutlines(db, survey, overture, city);
  if (!enough(byProgram.sure)) return null;

  const idsRead = (side: 'overture' | 'city'): Set<string> =>
    new Set([
      ...answers.flatMap((a) => a[side]),
      ...moves.filter((m) => m.source === side).map((m) => m.outline)
    ]);
  const published = {
    overture: await publishedOutlines(db, 'overture', idsRead('overture')),
    city: await publishedOutlines(db, 'city', idsRead('city'))
  };
  const seenOf = (side: 'overture' | 'city', id: string): string =>
    side === 'city' ? seenHash([], [published.city(id)]) : seenHash([published.overture(id)], []);
  const input = await choiceInput(db, survey, byProgram, city, answers, published);
  const { chosen, report: choice } = chooseOutlines(input);
  const { placed, report: moved } = moveAsRead(byProgram, { overture, city }, moves, seenOf);

  const isStale = new Set(choice.staleAnswers);
  const settled = await settleOverlaps(
    db,
    chosen.map((c) => ({ ...c, geom: outlineOf(c, placed), cutM2: 0 })),
    {
      mappedPairs: await mappedPairs(db, overture),
      built: async (outline) => builtShare(windowAt(survey.lidar, extentOf([outline])), outline),
      kept: new Set(
        chosen
          .filter(
            (c) =>
              c.source === 'overture' && (c.why === 'answer:overture' || c.why === 'answer:neither')
          )
          .map((c) => c.bid)
      ),
      misplaced: new Set(
        answers
          .filter(
            (a) =>
              a.choice === 'add' &&
              a.reason.startsWith('misplaced') &&
              !isStale.has(answerKey(a.overture, a.city))
          )
          .flatMap((a) => a.city)
      )
    }
  );

  const left = await roofsLeft(
    db,
    settled.placed,
    roofSources(placed, chosen, input.mostShared),
    async (outline) => windowAt(survey.lidar, extentOf([outline]))
  );
  const { placed: outlines, ...roofs } = applyRoofs(settled.placed, left, answers, (from) =>
    'city' in from ? seenOf('city', from.city) : seenOf('overture', from.overture)
  );
  const drawn = settled.placed.filter((o) => o.geom);
  const isDrawn = {
    overture: new Set(drawn.filter((o) => o.source === 'overture').map((o) => o.bid)),
    city: new Set(drawn.flatMap((o) => o.cityIds))
  };
  return {
    outlines,
    overture,
    city,
    placed,
    moves: {
      ...moved,
      unused: moves.filter((m) => !moved.stale.includes(m) && !isDrawn[m.source].has(m.outline))
    },
    input,
    choice,
    overlaps: settled.report,
    roofs: { left, ...roofs }
  };
}
