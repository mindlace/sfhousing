/**
 * Test helpers: a small page file from a few things, for the rules' tests on orders of events
 * hand.json does not hold. Not shipped; read by the specs only.
 */
import type {
  Demolition,
  HistoryFile,
  LotFacts,
  NewBuilding,
  PlanningCase,
  Project,
  Thing
} from '../file';

export const SURVEY = '2023-04-30';

/** A triangle 200 m by 200 m: 20,000 m², over LARGE_LOT_M2 (ruling R70). */
const LARGE_RING = [0, 0, 2000, 0, 0, 2000];

/** A new building with no days but those given. */
export function building(
  id: string,
  lots: string[],
  fields: Partial<NewBuilding> = {}
): NewBuilding {
  return {
    id,
    project: fields.project ?? id,
    lots,
    kind: 'building',
    filedAs: 'building',
    homes: 10,
    stories: 4,
    certificates: [],
    images: [],
    documents: [],
    imageRead: false,
    homesPermitted: 10,
    ...fields
  };
}

export function demolition(
  id: string,
  lots: string[],
  fields: Partial<Demolition> = {}
): Demolition {
  return {
    id,
    project: fields.project ?? id,
    lots,
    kind: 'demolition',
    homesRemoved: null,
    ...fields
  };
}

export function planningCase(
  id: string,
  lots: string[],
  fields: Partial<PlanningCase> = {}
): PlanningCase {
  return {
    id,
    project: fields.project ?? id,
    lots,
    kind: 'case',
    homesAppliedFor: 10,
    events: [],
    ...fields
  };
}

/**
 * A page file holding `things`, one project per project id, on `lots` (`tile`: a tile building
 * 10 m tall; `large`: a lot of 20,000 m², else 50 m²; `shared`: one the build counts shared, R81). Every building has a generator shape unless `noShape` names it (none) or `byLot`
 * does (its lot's ring, flat). `more.outlives`: by building id, the demolitions that do not end it (R85); `more.staysDrawn`: the buildings that stay drawn in their own shape (R87).
 */
export function historyFile(
  things: Thing[],
  lots: { id: string; tile?: boolean; large?: boolean; shared?: boolean }[],
  facts: LotFacts[] = [],
  noShape: string[] = [],
  byLot: string[] = [],
  more: { outlives?: Record<string, string[]>; staysDrawn?: string[] } = {}
): HistoryFile {
  const outlives = more.outlives ?? {};
  const projects = new Map<string, Project>();
  for (const t of things) {
    if (!projects.has(t.project))
      projects.set(t.project, { id: t.project, name: t.project, bucket: 0, things: [] });
    projects.get(t.project)!.things.push(t);
  }
  const ring = [0, 0, 100, 0, 0, 100];
  const buildings: HistoryFile['shapes']['buildings'] = {};
  for (const t of things)
    if (t.kind === 'building' && !noShape.includes(t.id))
      buildings[t.id] = byLot.includes(t.id)
        ? { by: 'lot', typology: 'walkup', stories: 0, parts: [{ ring, topM: 0 }] }
        : {
            by: 'generator',
            typology: 'walkup',
            stories: 4,
            parts: [{ ring, topM: 13.8 }],
            ...(more.staysDrawn?.includes(t.id) ? { staysDrawn: true as const } : {})
          };
  return {
    record: {
      form: 1,
      recordDate: '2026-12-04',
      rulerStart: '2005-01-01',
      source: { thingsKey: 'test', projectsKey: 'test' },
      projects: [...projects.values()],
      lots: facts
    },
    shapes: {
      datasetVersion: 'test',
      tileSurveyDay: SURVEY,
      lots: Object.fromEntries(
        lots.map((l) => [
          l.id,
          {
            ring: l.large ? LARGE_RING : ring,
            anchor: [-122.4, 37.77] as [number, number],
            tileTopM: l.tile ? 10 : null,
            ...(l.shared ? { shared: true as const } : {})
          }
        ])
      ),
      buildings,
      ...(Object.keys(outlives).length > 0 ? { outlives } : {})
    }
  };
}
