// The parts and days the deck timelapse GPU spec built (timelapse-extension.gpu.svelte.spec.ts),
// as TimedPackedCells for the mesh layer's sim GPU specs (Tasks 6–8). Four slots in projectId
// order: fx-1 completes (SW), fx-2 exits before construction (SE), fx-3 dies in construction
// (NW), fx-4 is footprint-only and completes (NE). fx-2's two revisions sit side by side (west
// half, then east half from day +200). Part order: 0 fx-1, 1 fx-2 rev 0, 2 fx-2 rev 1, 3 fx-3,
// 4 fx-4. The grid stands about 1 km north of the fixture's buildings.
import { packTimedCell, type TimedPackInput } from '../../pack-timed';
import type { TimedPackedCell } from '../../types';
import { localFrame } from '$lib/generator/geo';
import type { GeneratedBuilding, TypologyId } from '$lib/generator';
import type { Massing, Schedule } from '$lib/sim/world/input/types';

export const SIM_CENTRE: [number, number] = [-122.42, 37.77];
const FRAME = localFrame(SIM_CENTRE);
/** Base day; schedule days are offsets from it. */
export const B = 20000;

/** A rectangle ring (half-sizes hx, hy; default a 20 m square) centred (x, y) metres from SIM_CENTRE. */
export function square(x: number, y: number, hx = 10, hy = 10): [number, number][] {
  return [
    [x - hx, y - hy],
    [x - hx, y + hy],
    [x + hx, y + hy],
    [x + hx, y - hy]
  ].map(([px, py]) => FRAME.to(px, py));
}

export function building(
  typology: TypologyId,
  stories: number,
  ring: [number, number][],
  parcelId = `p-${typology}-${stories}`
): GeneratedBuilding {
  const ground = typology === 'midrise' ? 4.5 : 3.1;
  return {
    parcelId,
    source: 'user',
    typology,
    composition: 'simple',
    parts: [
      { footprint: ring, role: 'occupied', tone: 0, baseM: 0, topM: ground + (stories - 1) * 3.1 }
    ],
    stories,
    units: 10 * stories,
    floorAreaM2: 400 * stories,
    replacesExisting: true
  };
}

export function item(
  projectId: string,
  pathway: Schedule['pathway'],
  entered: Schedule['entered'],
  end: Schedule['end'],
  massings: Massing[],
  revDays: number[] = [Math.min(...Object.values(entered))]
): TimedPackInput {
  return {
    schedule: {
      projectId,
      origin: 'simulated',
      parcelIds: [projectId],
      pathway,
      entered,
      end,
      revisions: massings.map((m, i) => ({
        day: revDays[i],
        units: 40,
        stories: 'parts' in m ? m.stories : null
      })),
      existingUnits: 1,
      multiPhase: false,
      phase: null
    },
    massings,
    pickParcelId: projectId
  };
}

/** The deck spec's four projects; `shift` moves every date by that many days (a date-only change). */
export function stateItems(shift = 0): TimedPackInput[] {
  const d = (n: number) => B + n + shift;
  return [
    item(
      'fx-1',
      'discretionary',
      {
        filed: d(100),
        entitled: d(200),
        permitIssued: d(300),
        construction: d(400),
        complete: d(1200)
      },
      { kind: 'complete', day: d(1200) },
      [building('walkup', 5, square(-14, -14))]
    ),
    item(
      'fx-2',
      'streamlined',
      { filed: d(100), entitled: d(150), permitFiled: d(180) },
      { kind: 'exit', stage: 'permitFiled', reason: 'withdrawn', day: d(250) },
      [building('plex', 3, square(9, -14, 5, 10)), building('plex', 4, square(19, -14, 5, 10))],
      [d(100), d(200)]
    ),
    item(
      'fx-3',
      'discretionary',
      { filed: d(100), entitled: d(200), permitIssued: d(300), construction: d(350) },
      { kind: 'exit', stage: 'construction', reason: 'cancelled', day: d(750) },
      [building('midrise', 5, square(-14, 14))]
    ),
    item(
      'fx-4',
      'permitOnly',
      { permitFiled: d(150), permitIssued: d(300), construction: d(400), complete: d(1200) },
      { kind: 'complete', day: d(1200) },
      [{ footprint: square(14, 14) }]
    )
  ];
}

export const STATE_CELL: TimedPackedCell = packTimedCell('gpu-state', stateItems());

/** 12 days (offsets from B) covering every evalPart rule (the deck spec's list). */
export const STATE_DAYS = [
  50, // all hidden: before ghostFrom
  120, // planning ×3 (fx-2 rev 1 hidden: before its window); fx-4 hidden (later first stage)
  160, // fx-2 rev 0 and fx-4 permit; fx-1, fx-3 planning
  220, // permit ×4; fx-2 rev 0 hidden by its window's end, its rev 1 part visible from +200
  280, // fx-2 dying, hold (age 30)
  320, // ready ×3 (fx-2 still dying, hold)
  380, // fx-3 constructing below the first floor (zCut 0); fx-2 dying, fade
  600, // fx-1, fx-3 constructing above zCut; fx-2 hidden after death; fx-4 footprint ready
  800, // fx-3 dying with frozen construction floors (hold)
  950, // fx-3 dying, fade, floors frozen
  1100, // fx-1 floors capped at 0.9; fx-3 hidden after death
  1250 // fx-1 complete; fx-4 footprint at completion keeps the ready tint
].map((d) => B + d);

/** One complete walkup, `half` metres each side of SIM_CENTRE (a part seen whole from far out). */
export function bigCell(half: number, id = 'gpu-big'): TimedPackedCell {
  return packTimedCell(id, [
    item(
      'big-1',
      'discretionary',
      { filed: B, entitled: B + 1, permitIssued: B + 2, construction: B + 3, complete: B + 4 },
      { kind: 'complete', day: B + 4 },
      [building('walkup', 5, square(0, 0, half, half))]
    )
  ]);
}
