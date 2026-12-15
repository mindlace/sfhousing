import { permitNumberOf, type Claim, type EventKind, type Subject } from '../lib/claim';

export type ThingKind =
  | 'new-building permit'
  | 'alteration permit'
  | 'permit'
  | 'Planning project'
  | 'Planning record'
  | 'Planning case'
  | 'named building';

/** The value keys a thing shows as texts, in the order its texts are listed. */
export const TEXT_FIELDS = ['description', 'notes', 'projectName', 'quote'] as const;
/** The value keys a thing shows as facts about the work. No other value is shown. */
export const FACT_FIELDS = [
  'permitType',
  'constructionType',
  'sitePermit',
  'recordType',
  'newConstruction',
  'sb35',
  'ab2162',
  'housingSustainabilityDist',
  'da',
  'documentType',
  'form',
  'tenure',
  'unitCategory',
  'projectType',
  'applicationStatus',
  'densityBonusApproved',
  'densityBonusReceived',
  'permittedBy',
  'documentTitle'
] as const;
type TextField = (typeof TEXT_FIELDS)[number];
type FactField = (typeof FACT_FIELDS)[number];

/** The nine events that mark a stage of a building's life. */
export const STAGES: ReadonlySet<EventKind> = new Set<EventKind>([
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

export interface Text {
  text: string;
  field: TextField;
  sources: string[];
}
export interface Fig {
  source: string;
  amounts: Record<string, number>;
}
export interface DayOf {
  event: EventKind;
  day: string;
  source: string;
  year_only?: true;
  detail?: string;
}
export interface Fact {
  name: FactField;
  value: string;
  sources: string[];
}
export interface Thing {
  key: string;
  subject: Subject;
  sources: string[];
  kind: ThingKind;
  recordType: string | null;
  /** Every distinct text, whole, by field, then source rank, then first claim id. */
  descriptions: Text[];
  address: string | null;
  /** Every distinct form of the address, `address` first, the rest sorted. */
  addresses: string[];
  lots: string[];
  sites: string[];
  /** By source: every figure name, the largest of each. */
  figures: Fig[];
  /** Every dated claim but a link, judgment, project or yearly total; implausible ones out. */
  days: DayOf[];
  statuses: string[];
  facts: Fact[];
  firstClaim: string;
}
export interface Statement {
  from: string;
  to: string;
  kind: 'parent' | 'permit';
  field: string;
  claim: string;
  source: string;
}
export interface Index {
  things: Map<string, Thing>;
  statements: Statement[];
  bySite: Map<string, string[]>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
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
const UNDATED: ReadonlySet<EventKind> = new Set<EventKind>([
  'link',
  'judgment',
  'project',
  'yearly-total'
]);

/** 'permit:201910073782', 'case:2015-000453PRJ', 'building:Academe 198'. */
export function thingKey(s: Subject): string {
  const id = s.id.trim();
  if (s.type === 'permit') return `permit:${permitNumberOf(s.id) ?? id.toUpperCase()}`;
  if (s.type === 'case') return `case:${id.toUpperCase()}`;
  return `${s.type}:${id}`;
}

const isThing = (s: Subject): boolean =>
  s.type === 'permit' || s.type === 'case' || s.type === 'building';

/** A text's place: field, source rank, claim id; the smallest a text was written at wins. */
interface TextAcc {
  field: number;
  rank: number;
  id: string;
  sources: Set<string>;
}

interface Acc {
  subject: Subject;
  sources: Set<string>;
  newcon: boolean;
  named: boolean;
  permitTypes: Set<string>;
  projects: boolean;
  records: boolean;
  recordType: string | null;
  texts: Map<string, TextAcc>;
  planningAddress: { id: string; text: string } | null;
  permitRow: { primary: boolean; id: string; text: string } | null;
  pipelineName: { id: string; text: string } | null;
  addresses: Set<string>;
  lots: Set<string>;
  figures: Map<string, Map<string, number>>;
  days: Map<string, DayOf>;
  statuses: Set<string>;
  facts: Map<string, { name: FactField; value: string; sources: Set<string> }>;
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
    texts: new Map(),
    planningAddress: null,
    permitRow: null,
    pipelineName: null,
    addresses: new Set(),
    lots: new Set(),
    figures: new Map(),
    days: new Map(),
    statuses: new Set(),
    facts: new Map(),
    firstClaim: claimId
  };
}

const byPlace = (a: TextAcc, b: TextAcc): number =>
  a.field - b.field || a.rank - b.rank || cmp(a.id, b.id);

function addText(a: Acc, text: string, at: TextAcc): void {
  const cur = a.texts.get(text);
  if (!cur) {
    a.texts.set(text, at);
    return;
  }
  for (const s of at.sources) cur.sources.add(s);
  if (byPlace(at, cur) < 0) {
    cur.field = at.field;
    cur.rank = at.rank;
    cur.id = at.id;
  }
}

const smaller = <T extends { id: string }>(cur: T | null, next: T): T =>
  cur === null || next.id < cur.id ? next : cur;

/** What a day says beyond its event: a milestone's name, an inspection, a status, a decision. */
function detailOf(c: Claim): string | undefined {
  const v = c.values;
  if (c.event === 'milestone') return v.milestone || undefined;
  if (c.event === 'inspection') {
    const s = [v.kind, v.result].filter(Boolean).join(': ');
    return s || undefined;
  }
  if (c.event === 'status') return v.status || undefined;
  if (c.event === 'decided') return v.decision || undefined;
  return undefined;
}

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

  TEXT_FIELDS.forEach((field, i) => {
    const text = v[field];
    if (text)
      addText(a, text, {
        field: i,
        rank: DESCRIPTION_RANK[source] ?? 3,
        id: c.id,
        sources: new Set([source])
      });
  });
  for (const name of FACT_FIELDS) {
    const value = v[name];
    if (!value) continue;
    const k = `${name}\u0000${value}`;
    const f = a.facts.get(k);
    if (f) f.sources.add(source);
    else a.facts.set(k, { name, value, sources: new Set([source]) });
  }

  if (v.address) a.addresses.add(v.address);
  if (v.address && source.startsWith('datasf-planning-'))
    a.planningAddress = smaller(a.planningAddress, { id: c.id, text: v.address });
  if (v.streetName || v.streetNumber) {
    const text = [v.streetNumber, v.streetName, v.streetSuffix].filter(Boolean).join(' ');
    a.addresses.add(text);
    const row = { primary: v.primaryAddress === 'Y', id: c.id, text };
    const cur = a.permitRow;
    if (
      cur === null ||
      (row.primary && !cur.primary) ||
      (row.primary === cur.primary && row.id < cur.id)
    )
      a.permitRow = row;
  }
  if (source === 'datasf-dev-pipeline' && v.name) {
    a.addresses.add(v.name);
    a.pipelineName = smaller(a.pipelineName, { id: c.id, text: v.name });
  }

  if (c.event === 'link' && c.link?.type === 'lot') a.lots.add(c.link.id);

  const amounts = { ...c.figures };
  if (source === 'datasf-dev-pipeline' && amounts.netHomes === undefined) {
    if (amounts.newHomes !== undefined) amounts.netHomes = amounts.newHomes;
  }
  const names = Object.keys(amounts);
  if (names.length > 0) {
    let fig = a.figures.get(source);
    if (!fig) a.figures.set(source, (fig = new Map()));
    for (const n of names) {
      const cur = fig.get(n);
      if (cur === undefined || amounts[n] > cur) fig.set(n, amounts[n]);
    }
  }

  if (c.when && c.implausible === null && !UNDATED.has(c.event)) {
    const detail = detailOf(c);
    const d: DayOf =
      'day' in c.when
        ? { event: c.event, day: c.when.day, source }
        : { event: c.event, day: String(c.when.year), source, year_only: true };
    if (detail !== undefined) d.detail = detail;
    a.days.set(`${d.day}|${d.event}|${d.source}|${d.year_only ? 'y' : ''}|${detail ?? ''}`, d);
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

const sorted = (s: Iterable<string>): string[] => [...s].sort(cmp);

function finish(key: string, a: Acc, lots: ReadonlyMap<string, string>): Thing {
  const lotIds = sorted(a.lots);
  const sites = sorted(new Set(lotIds.map((id) => lots.get(id) ?? id.trim().toUpperCase())));
  const days = [...a.days.values()].sort(
    (x, y) =>
      cmp(x.day, y.day) ||
      cmp(x.event, y.event) ||
      cmp(x.source, y.source) ||
      cmp(x.detail ?? '', y.detail ?? '')
  );
  const address = a.planningAddress?.text ?? a.permitRow?.text ?? a.pipelineName?.text ?? null;
  const others = sorted([...a.addresses].filter((x) => x !== address));
  return {
    key,
    subject: a.subject,
    sources: sorted(a.sources),
    kind: kindOf(a.subject.type, a),
    recordType: a.records ? a.recordType : null,
    descriptions: [...a.texts]
      .sort(([, x], [, y]) => byPlace(x, y))
      .map(([text, t]) => ({ text, field: TEXT_FIELDS[t.field], sources: sorted(t.sources) })),
    address,
    addresses: address === null ? others : [address, ...others],
    lots: lotIds,
    sites,
    figures: [...a.figures]
      .sort(([x], [y]) => cmp(x, y))
      .map(([source, m]) => ({
        source,
        amounts: Object.fromEntries([...m].sort(([x], [y]) => cmp(x, y)))
      })),
    days,
    statuses: sorted(a.statuses),
    facts: [...a.facts.values()]
      .sort((x, y) => cmp(x.name, y.name) || cmp(x.value, y.value))
      .map((f) => ({ name: f.name, value: f.value, sources: sorted(f.sources) })),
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
        field: c.field!,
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
      const n = f.amounts[k];
      if (n !== undefined && (m === null || n > m)) m = n;
    }
    return m;
  };
  return max('proposedHomes') ?? max('netHomes') ?? 0;
}

export function addsHomes(t: Thing): boolean {
  return t.figures.some(({ amounts: f }) => {
    const proposed = f.proposedHomes;
    const net = f.netHomes;
    return (
      (proposed !== undefined && proposed - (f.existingHomes ?? 0) >= 1) ||
      (net !== undefined && net >= 1)
    );
  });
}

/** A permit thing whose desk rows give type 6. */
export function isDemolition(t: Thing): boolean {
  return (
    t.subject.type === 'permit' && t.facts.some((f) => f.name === 'permitType' && f.value === '6')
  );
}
