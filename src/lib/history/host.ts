/**
 * The history worker's work, apart from the worker so Node tests drive it: read and check the
 * page file, lay it out for the map (`historyFeed`), then work out the headline for every day of
 * the ruler, and answer panel requests. The page does none of this on its main thread: on the
 * real file it takes about a second.
 */
import { packTimedTransferables } from '$lib/map/pack-timed';
import { Headline } from './count';
import { dayOfText, isDayText } from './days';
import { historyFeed } from './feed';
import type { HistoryFile, Project } from './file';
import { loadHistory } from './load';
import { panelView, planOf, type PanelView } from './panel';
import type { HistoryPlan } from './lots';
import { homes as homesText } from './copy';
import type { FromWorker, ProjectEntry, ToWorker } from './protocol';

export interface HistoryHostDeps {
  fetch: typeof globalThis.fetch;
  post(msg: FromWorker, transfer: Transferable[]): void;
  /** The headline's table; tests stand in a failing one. */
  headline?: typeof headlineTable;
}

/** The headline's four figures for every day from the ruler's start to the record's date. */
export function headlineTable(
  f: HistoryFile,
  plan: HistoryPlan = planOf(f)
): { start: number; values: Int32Array } {
  const start = dayOfText(f.record.rulerStart);
  const end = dayOfText(f.record.recordDate);
  const headline = new Headline(f, plan);
  const values = new Int32Array(4 * (end - start + 1));
  for (let day = start; day <= end; day++) {
    const at = headline.at(day);
    const i = 4 * (day - start);
    values[i] = at.completed;
    values[i + 1] = at.removed;
    values[i + 2] = at.underWay;
    values[i + 3] = at.stalled;
  }
  return { start, values };
}

/** A project's first placed lot's label point. */
function anchorOf(f: HistoryFile, p: Project): [number, number] | null {
  for (const t of p.things)
    for (const lot of t.lots) {
      const placed = f.shapes.lots[lot];
      if (placed) return placed.anchor;
    }
  return null;
}

/** The year of a project's first recorded day: the least day text any of its things carries. */
export function firstYear(p: Project): number | null {
  let first: string | null = null;
  const see = (v: unknown) => {
    if (typeof v === 'string' && isDayText(v) && (first === null || v < first)) first = v;
  };
  for (const t of p.things)
    for (const v of Object.values(t)) {
      if (Array.isArray(v)) v.forEach(see);
      else see(v);
    }
  return first === null ? null : Number((first as string).slice(0, 4));
}

/** A project's largest homes figure: applied for, permitted or its own; null when none. */
function homesOfProject(p: Project): number | null {
  let most = 0;
  for (const t of p.things) {
    const figures =
      t.kind === 'case'
        ? [t.homesAppliedFor]
        : t.kind === 'building'
          ? [t.homesPermitted, t.homes]
          : t.kind === 'alteration'
            ? [t.after]
            : [t.homesRemoved];
    for (const n of figures) if (n !== null && n !== undefined && n > most) most = n;
  }
  return most > 0 ? most : null;
}

/** Find's entries; equal names and years told apart by homes, else by first thing's number. */
export function projectEntries(f: HistoryFile): ProjectEntry[] {
  const entries = f.record.projects.map((p) => ({
    id: p.id,
    name: p.name,
    bucket: p.bucket,
    at: anchorOf(f, p),
    year: firstYear(p),
    detail: null as string | null
  }));
  const groups = new Map<string, number[]>();
  entries.forEach((e, i) => {
    const k = `${e.name}\u0000${e.year}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  });
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const homes = members.map((i) => homesOfProject(f.record.projects[i]));
    const apart = homes.every((h) => h !== null) && new Set(homes).size === homes.length;
    members.forEach((i, k) => {
      const first = f.record.projects[i].things[0];
      entries[i].detail = apart
        ? homesText(homes[k]!)
        : (first?.id.slice(first.id.indexOf(':') + 1) ?? null);
    });
  }
  return entries;
}

export function createHistoryHost(deps: HistoryHostDeps) {
  let file: HistoryFile | null = null;

  async function open(key: string): Promise<void> {
    file = null;
    let f: HistoryFile;
    try {
      f = await loadHistory(key, deps.fetch);
      // One plan for the map, the headline and the panels.
      const plan = planOf(f);
      const feed = historyFeed(f, plan);
      const buffers = new Set<ArrayBuffer>();
      for (const c of feed.update.cells) for (const b of packTimedTransferables(c)) buffers.add(b);
      for (const column of [
        feed.looks.kind,
        feed.looks.from,
        feed.looks.to,
        feed.looks.startIndices,
        feed.looks.positions,
        feed.looks.baseM,
        feed.looks.topM,
        feed.looks.floors,
        feed.looks.anchor,
        feed.looks.homes,
        feed.looks.markOf,
        ...(feed.looks.groundM ? [feed.looks.groundM] : [])
      ])
        buffers.add(column.buffer as ArrayBuffer);
      deps.post(
        {
          type: 'feed',
          update: feed.update,
          looks: feed.looks,
          hideLots: feed.hideLots,
          slotOf: feed.slotOf,
          projects: projectEntries(f),
          recordDate: f.record.recordDate,
          rulerStart: f.record.rulerStart,
          datasetVersion: f.shapes.datasetVersion
        },
        [...buffers]
      );
      // Panels can be answered from here, whatever the headline does.
      file = f;
      const table = (deps.headline ?? headlineTable)(f, plan);
      deps.post({ type: 'headline', ...table }, [table.values.buffer]);
    } catch (e) {
      deps.post({ type: 'failed', message: e instanceof Error ? e.message : String(e) }, []);
    }
  }

  function panel(msg: Extract<ToWorker, { type: 'panel' }>): void {
    const p = file?.record.projects.find((x) => x.id === msg.project);
    let view: PanelView | null;
    try {
      view = file && p ? panelView(p, msg.things, file, msg.day) : null;
    } catch {
      // A view that cannot be made is answered with nothing: the panel says it couldn't load.
      view = null;
    }
    deps.post({ type: 'panel', id: msg.id, view }, []);
  }

  return {
    async handle(msg: ToWorker): Promise<void> {
      if (msg.type === 'open') await open(msg.key);
      else panel(msg);
    }
  };
}
