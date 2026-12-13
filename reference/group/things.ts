import { permitNumberOf, type Claim, type EventKind, type Subject } from '../lib/claim';

export type ThingKind =
  | 'new-building permit'
  | 'alteration permit'
  | 'permit'
  | 'Planning project'
  | 'Planning record'
  | 'Planning case'
  | 'named building';

export interface Fig {
  source: string;
  proposedHomes?: number;
  existingHomes?: number;
  netHomes?: number;
  stories?: number;
}
export interface DayOf {
  event: EventKind;
  day: string;
  source: string;
}
export interface Thing {
  key: string;
  subject: Subject;
  sources: string[];
  kind: ThingKind;
  recordType: string | null;
  descriptions: string[];
  address: string | null;
  lots: string[];
  sites: string[];
  figures: Fig[];
  days: DayOf[];
  statuses: string[];
  firstClaim: string;
}
export interface Statement {
  from: string;
  to: string;
  kind: 'parent' | 'permit';
  claim: string;
  source: string;
}
export interface Index {
  things: Map<string, Thing>;
  statements: Statement[];
  bySite: Map<string, string[]>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const DESCRIPTION_CUT = 600;
const DESCRIPTIONS = 3;
const DAYS = 40;
const STATUSES = 12;
const STAGES: ReadonlySet<EventKind> = new Set<EventKind>([
  'filed',
  'created',
  'decided',
  'entitled',
  'issued',
  'first-construction-document',
  'certificate',
  'completed',
  'closed'
]);
const DESCRIPTION_RANK: Record<string, number> = {
  'datasf-permits-cited': 0,
  'datasf-planning-projects': 1,
  'datasf-dev-pipeline': 2
};
const STATEMENT_FIELDS: Record<string, 'parent' | 'permit'> = {
  parent_id: 'parent',
  building_permits: 'permit',
  bpa_no: 'permit'
};

/** 'permit:201910073782', 'case:2015-000453PRJ', 'building:Academe 198'. */
export function thingKey(s: Subject): string {
  const id = s.id.trim();
  if (s.type === 'permit') return `permit:${permitNumberOf(s.id) ?? id.toUpperCase()}`;
  if (s.type === 'case') return `case:${id.toUpperCase()}`;
  return `${s.type}:${id}`;
}

const isThing = (s: Subject): boolean =>
  s.type === 'permit' || s.type === 'case' || s.type === 'building';

interface Acc {
  subject: Subject;
  sources: Set<string>;
  newcon: boolean;
  named: boolean;
  permitTypes: Set<string>;
  projects: boolean;
  records: boolean;
  recordType: string | null;
  descriptions: { rank: number; id: string; text: string }[];
  planningAddress: { id: string; text: string } | null;
  permitRow: { primary: boolean; id: string; text: string } | null;
  pipelineName: { id: string; text: string } | null;
  lots: Set<string>;
  figures: Map<string, Fig>;
  days: Map<string, DayOf>;
  statuses: Set<string>;
  firstClaim: string;
}

function accOf(about: Subject, claimId: string): Acc {
  return {
    subject: { type: about.type, id: thingKey(about).slice(about.type.length + 1) },
    sources: new Set(),
    newcon: false,
    named: false,
    permitTypes: new Set(),
    projects: false,
    records: false,
    recordType: null,
    descriptions: [],
    planningAddress: null,
    permitRow: null,
    pipelineName: null,
    lots: new Set(),
    figures: new Map(),
    days: new Map(),
    statuses: new Set(),
    firstClaim: claimId
  };
}

const byRank = (a: { rank: number; id: string }, b: { rank: number; id: string }): number =>
  a.rank - b.rank || cmp(a.id, b.id);

function addDescription(a: Acc, rank: number, id: string, text: string): void {
  const same = a.descriptions.find((d) => d.text === text);
  if (same) {
    if (byRank({ rank, id }, same) < 0) {
      same.rank = rank;
      same.id = id;
    }
  } else a.descriptions.push({ rank, id, text });
  a.descriptions.sort(byRank);
  if (a.descriptions.length > DESCRIPTIONS) a.descriptions.length = DESCRIPTIONS;
}

const smaller = <T extends { id: string }>(cur: T | null, next: T): T =>
  cur === null || next.id < cur.id ? next : cur;

function take(a: Acc, c: Claim): void {
  const source = c.row.source;
  const v = c.values;
  a.sources.add(source);
  if (c.id < a.firstClaim) a.firstClaim = c.id;
  if (source === 'datasf-permits-newcon') a.newcon = true;
  if (source === 'datasf-permits-named') a.named = true;
  if (source === 'datasf-planning-projects') a.projects = true;
  if (source === 'datasf-planning-records') {
    a.records = true;
    if (v.recordType && (a.recordType === null || v.recordType < a.recordType))
      a.recordType = v.recordType;
  }
  if (v.permitType) a.permitTypes.add(v.permitType);

  if (v.description) {
    const text = v.description.slice(0, DESCRIPTION_CUT);
    addDescription(a, DESCRIPTION_RANK[source] ?? 3, c.id, text);
  }
  if (v.address && source.startsWith('datasf-planning-'))
    a.planningAddress = smaller(a.planningAddress, { id: c.id, text: v.address });
  if (v.streetName || v.streetNumber) {
    const text = [v.streetNumber, v.streetName, v.streetSuffix].filter(Boolean).join(' ');
    const row = { primary: v.primaryAddress === 'Y', id: c.id, text };
    const cur = a.permitRow;
    if (
      cur === null ||
      (row.primary && !cur.primary) ||
      (row.primary === cur.primary && row.id < cur.id)
    )
      a.permitRow = row;
  }
  if (source === 'datasf-dev-pipeline' && v.name)
    a.pipelineName = smaller(a.pipelineName, { id: c.id, text: v.name });

  if (c.event === 'link' && c.link?.type === 'lot') a.lots.add(c.link.id);

  const f = c.figures;
  const net = f.netHomes ?? (source === 'datasf-dev-pipeline' ? f.newHomes : undefined);
  if (
    f.proposedHomes !== undefined ||
    f.existingHomes !== undefined ||
    net !== undefined ||
    f.stories !== undefined
  ) {
    let fig = a.figures.get(source);
    if (!fig) a.figures.set(source, (fig = { source }));
    const max = (k: 'proposedHomes' | 'existingHomes' | 'netHomes' | 'stories', n?: number) => {
      if (n !== undefined && (fig[k] === undefined || n > fig[k]!)) fig[k] = n;
    };
    max('proposedHomes', f.proposedHomes);
    max('existingHomes', f.existingHomes);
    max('netHomes', net);
    max('stories', f.stories);
  }

  if (c.when && 'day' in c.when && c.implausible === null && STAGES.has(c.event)) {
    const d: DayOf = { event: c.event, day: c.when.day, source };
    a.days.set(`${d.day}|${d.event}|${d.source}`, d);
  }

  if (v.status) a.statuses.add(`${source}: ${v.status}`);
  if (c.event === 'decided' && v.decision) a.statuses.add(`${source}: decided ${v.decision}`);
}

function kindOf(type: Subject['type'], a: Acc): ThingKind {
  if (type === 'building') return 'named building';
  if (type === 'case') {
    if (a.projects) return 'Planning project';
    return a.records ? 'Planning record' : 'Planning case';
  }
  if (a.newcon || a.permitTypes.has('1') || a.permitTypes.has('2')) return 'new-building permit';
  if (a.named || a.permitTypes.has('3') || a.permitTypes.has('8')) return 'alteration permit';
  return 'permit';
}

function finish(key: string, a: Acc, lots: ReadonlyMap<string, string>): Thing {
  const lotIds = [...a.lots].sort(cmp);
  const sites = [...new Set(lotIds.map((id) => lots.get(id) ?? id.trim().toUpperCase()))].sort(cmp);
  const days = [...a.days.values()]
    .sort((x, y) => cmp(x.day, y.day) || cmp(x.event, y.event) || cmp(x.source, y.source))
    .slice(0, DAYS);
  return {
    key,
    subject: a.subject,
    sources: [...a.sources].sort(cmp),
    kind: kindOf(a.subject.type, a),
    recordType: a.records ? a.recordType : null,
    descriptions: a.descriptions.map((d) => d.text),
    address: a.planningAddress?.text ?? a.permitRow?.text ?? a.pipelineName?.text ?? null,
    lots: lotIds,
    sites,
    figures: [...a.figures.values()].sort((x, y) => cmp(x.source, y.source)),
    days,
    statuses: [...a.statuses].sort(cmp).slice(0, STATUSES),
    firstClaim: a.firstClaim
  };
}

/** One pass over the claims; holds a Thing per subject, never the claims. */
export function buildIndex(claims: Iterable<Claim>, lots: ReadonlyMap<string, string>): Index {
  const accs = new Map<string, Acc>();
  const statements: Statement[] = [];
  for (const c of claims) {
    if (!isThing(c.about)) continue;
    const key = thingKey(c.about);
    let a = accs.get(key);
    if (!a) accs.set(key, (a = accOf(c.about, c.id)));
    take(a, c);
    const kind = c.field !== null ? STATEMENT_FIELDS[c.field] : undefined;
    if (c.event === 'link' && c.about.type === 'case' && c.link && kind !== undefined)
      statements.push({
        from: key,
        to: thingKey(c.link),
        kind,
        claim: c.id,
        source: c.row.source
      });
  }
  const things = new Map<string, Thing>();
  const bySite = new Map<string, string[]>();
  for (const key of [...accs.keys()].sort(cmp)) {
    const t = finish(key, accs.get(key)!, lots);
    things.set(key, t);
    for (const s of t.sites) {
      const list = bySite.get(s);
      if (list) list.push(key);
      else bySite.set(s, [key]);
    }
  }
  statements.sort(
    (x, y) => cmp(x.from, y.from) || cmp(x.to, y.to) || cmp(x.kind, y.kind) || cmp(x.claim, y.claim)
  );
  const sortedSites = new Map<string, string[]>();
  for (const s of [...bySite.keys()].sort(cmp)) sortedSites.set(s, bySite.get(s)!);
  return { things, statements, bySite: sortedSites };
}

export function homesOf(t: Thing): number {
  const max = (k: 'proposedHomes' | 'netHomes'): number | null => {
    let m: number | null = null;
    for (const f of t.figures) {
      const n = f[k];
      if (n !== undefined && (m === null || n > m)) m = n;
    }
    return m;
  };
  return max('proposedHomes') ?? max('netHomes') ?? 0;
}

export function addsHomes(t: Thing): boolean {
  return t.figures.some(
    (f) =>
      (f.proposedHomes !== undefined && f.proposedHomes - (f.existingHomes ?? 0) >= 1) ||
      (f.netHomes !== undefined && f.netHomes >= 1)
  );
}
