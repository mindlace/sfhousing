/**
 * Provenance (spec §4.10). Pure: turns the calibration, the T8 score and
 * `projects.json` into sections of plain strings for About's assumptions (`ProvenanceBody.svelte`,
 * in `/about` and in `/sim`'s `AboutDialog`). Transition shares
 * come from `cumulativeIncidence` (tail included); nothing here re-derives them.
 */
import { formatCount, formatPercent } from '$lib/scoreboard/format';
import {
  AVERAGE_DRAWN,
  DRAW_UP_FRONT,
  LAND_PER_HOME,
  MARKET_TERMS,
  PROTOTYPES,
  PROTOTYPE_BINNING,
  TYPED_TERM_RANGES,
  resolveTerms,
  type ResolvedTerms,
  type TermKey
} from '$lib/sim/finance';
import { MONEY_SOURCES } from '$lib/sim/world/score/finance';
import { PIPELINE_RECORDED } from '$lib/sim/world/rules/funding';
import { marketLevel } from '$lib/sim/world/input/market';
import { REFERENCES, RHNA_DEADLINE } from '$lib/sim/world/score/targets';
import { M1_TARGETS } from '$lib/scoreboard/targets';
import { noSourcedValueText, termTitle, typedTermText } from '$lib/sim-page/funding-copy';
import type { TimelineScore } from '$lib/sim/protocol';
import { cumulativeIncidence } from '$lib/timelapse/model';
import type { ProjectsFile } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import type { CarModel } from '$lib/sim/cars/types';
import type {
  AffordableModel,
  Calibration,
  FeatureId,
  MarketModel,
  Pathway,
  Provenance,
  RoundsModel,
  Stage,
  Transition
} from '$lib/timelapse/types';
import { transitionSectionId, LOCAL_PROGRAM_SECTION_ID } from './card';
import { MEASURE_SERIES, SERIES_NAME } from './chart';
import { formatDate, formatDollars, formatSourcePercent } from './format';
import {
  MARKET_FUNDING_SENTENCE4,
  MARKET_HOLD_SENTENCE,
  MARKET_INTRO_SENTENCE,
  marketShare
} from './market-view';
import { EXIT_LABEL, PATHWAY_LABEL, TIER_LABEL, inStageLabel } from './labels';

export interface ProvEntry {
  id: string;
  title: string;
  prov: Provenance;
  /** Tier label, label, method, "based on N records", "records from … to …", then fixed sentences. */
  lines: string[];
  /** A second provenance line, for a transition's tail beyond the observed months. */
  tail: Provenance | null;
  /** 'Within 12 months: …' lines; transitions only. */
  shares: string[];
  /** Tier 3 or 4: the dialog adds `NOT_SF_NOTE`. */
  research: boolean;
}

export interface ProvSection {
  id: string;
  heading: string;
  intro: string[];
  entries: ProvEntry[];
  tables: { caption: string; head: string[]; rows: string[][] }[];
}

export const HOW_TO_READ_SENTENCE =
  'Every number the simulation uses comes from the best evidence available, and says which kind it is.';

export const PERMIT_WINDOW_SENTENCE =
  'Building-permit stages use records from 2015 on; earlier permits moved much faster.';

export const PHASE_GAP_SENTENCE =
  "This gap is measured on building permits alone, so its records start earlier than the stage tables'.";

export const PATHWAY_RULE_SENTENCE =
  'New projects on Local Program parcels always take the streamlined path. That is a rule (administrative approval with a 180-day clock), tier 1. The shares below apply to other parcels.';

export const PLAN_EFFECT_SENTENCE =
  "To see what the plan itself does, each future is run twice: once with the Family Zoning Plan, and once as the same city simulated under the old zoning, with the same luck. The difference between the two is the plan's effect. Some homes would have been built anyway; they are not counted here.";

export const TWIN_RESIZE_SENTENCE =
  "Under the old zoning a real project's resize is capped by the old height limit, so its size can differ between the two runs. That difference is a real effect of the plan, but it appears only in 'from today's pipeline', not in 'What current law added' or 'What your policy added', so that the published estimates compare like with like.";

export const PHASE_DELAY_SENTENCE =
  "Where no published schedule gives a start date, the first phase starts after the master plan's approval by a gap drawn from the phase gap. That is the typical gap between successive phases of past projects, used here as a stand-in for the wait before the first phase (tier 2, proxy).";

export const UNENRICHED_SENTENCE =
  "These are simulated as one project each. Where the site has lots that no other project holds, the project is drawn as one footprint on them. Where another project in the pipeline already holds every lot (in every known case, one of the same development's own phases), it is counted in the score but not drawn.";

export const QUALITY_SECTION_ID = 'src-quality';
export const QUALITY_HEADING = 'How the records were checked';

export const QUALITY_INTRO =
  "The city's records are checked for missing and impossible values before the simulation uses them. Every rule that changes or estimates a value is listed in each data build with how often it fired. The rules below changed a value of at least one project in today's pipeline; that project's card says so.";

export const QUALITY_EMPTY = "No project's values were changed by the data checks.";

export const QUALITY_PARCEL_SENTENCE =
  "Checks on the assessor's roll and on the stage tables follow the same rules; a value they replace is marked as estimated in the data and is never shown as a record.";

export const QUALITY_LOAD_FAILED = "The list of data checks couldn't be loaded.";

/** The car model's section (car-ownership Task 12): About's Cars section links it. */
export const CARS_SECTION_ID = 'src-cars';

export const NOT_SF_NOTE = 'Not from San Francisco records.';

/** Public money's three opening lines (money-page U1), in order. */
export const MONEY_OPENING_LINES = [
  "A project the City backs gets the City's money once the City's sources hold its gap.",
  'State and federal money is won in rounds, at the odds on record.',
  'Construction waits for the bond and credit award.'
] as const;

/**
 * The site draw's entry when the calibration has none (money-page sec-design-about): "An even
 * draw among the lots a call admits: too few bought lots are on record to fit one.", as label
 * and method.
 */
export const EVEN_SITE_DRAW: Provenance = {
  tier: 4,
  label: 'An even draw among the lots a call admits',
  sources: [],
  method: 'Too few bought lots are on record to fit one.'
};

const SHARE_MONTHS = [12, 24, 60] as const;
const PERMIT_STAGES: readonly Stage[] = ['permitFiled', 'permitIssued', 'construction'];

const pct = (x: number) => `${Math.round(100 * x)}%`;
const isResearch = (p: Provenance) => p.tier >= 3;

/** Tier label, label, method, then the record count and window when the provenance has them. */
export function provenanceLines(p: Provenance): string[] {
  const lines = [TIER_LABEL[p.tier], p.label, p.method];
  if (p.n !== undefined) lines.push(`based on ${formatCount(p.n)} records`);
  if (p.window !== undefined) lines.push(`records from ${p.window[0]} to ${p.window[1]}`);
  return lines;
}

/** "Within 12 months: 34% advanced, 5% withdrawn", for 12, 24 and 60 months. */
export function transitionShares(t: Transition): string[] {
  return SHARE_MONTHS.map((k) => {
    const inc = cumulativeIncidence(t, k);
    const parts = [`${pct(inc.advance)} advanced`];
    for (const [reason, share] of Object.entries(inc.exit)) {
      parts.push(`${pct(share)} ${EXIT_LABEL[reason as keyof typeof EXIT_LABEL] ?? reason}`);
    }
    return `Within ${k} months: ${parts.join(', ')}`;
  });
}

function entry(
  id: string,
  title: string,
  prov: Provenance,
  extra: { after?: string[]; shares?: string[]; tail?: Provenance } = {}
): ProvEntry {
  return {
    id,
    title,
    prov,
    lines: [...provenanceLines(prov), ...(extra.after ?? [])],
    tail: extra.tail ?? null,
    shares: extra.shares ?? [],
    research: isResearch(prov)
  };
}

function transitionEntry(p: Pathway, s: Exclude<Stage, 'complete'>, t: Transition): ProvEntry {
  return entry(transitionSectionId(p, s), `${PATHWAY_LABEL[p]}: ${inStageLabel(s)}`, t.provenance, {
    after: PERMIT_STAGES.includes(s) ? [PERMIT_WINDOW_SENTENCE] : [],
    shares: transitionShares(t),
    tail: t.tailProvenance
  });
}

function transitionsSection(cal: Calibration): ProvSection {
  const entries: ProvEntry[] = [];
  for (const p of PATHWAYS) {
    for (const s of STAGE_ORDER) {
      if (s === 'complete') continue;
      const t = cal.transitions[p][s];
      if (t) entries.push(transitionEntry(p, s, t));
    }
    if (p === 'streamlined') {
      entries.push(
        entry(
          LOCAL_PROGRAM_SECTION_ID,
          'Local Program projects use the streamlined tables',
          cal.streamlinedForLocalProgram
        )
      );
    }
  }
  return {
    id: 'src-transitions',
    heading: 'How projects move through the stages',
    intro: [],
    entries,
    tables: []
  };
}

const LAND_USE = ['residential', 'mixed', 'commercial', 'pdr', 'vacant', 'other'];

const FEATURE_LABEL: Record<FeatureId, string> = {
  potentialRatio: 'Homes likely built ÷ homes there now',
  existingUnits: 'Homes there now',
  lotAreaM2: 'Lot area (square meters)',
  yearBuilt: 'Year built',
  storiesGap: 'Stories likely built above the existing building',
  improvementShare: 'Share of assessed value in the building',
  rentControlLikely: 'Likely rent-controlled (2 or more homes, built before 1979)',
  landUseClass: 'Land use',
  choiceMargin: 'Profit margin of the best building',
  valueOverCost: 'Value over cost of the best building'
};

const CATEGORIES: Partial<Record<FeatureId, string[]>> = {
  landUseClass: LAND_USE,
  rentControlLikely: ['no', 'yes']
};

function binText(feature: FeatureId, bins: number[], j: number): string {
  const names = CATEGORIES[feature];
  if (names) return names[bins[j]] ?? String(bins[j]);
  if (bins.length === 1) return 'any';
  if (j === 0) return `under ${bins[1]}`;
  if (j === bins.length - 1) return `${bins[j]} or more`;
  return `${bins[j]} to under ${bins[j + 1]}`;
}

/** Two decimals, U+2212 for negatives, no trailing zeros. */
function coefText(x: number): string {
  const r = Number(x.toFixed(2));
  return (r < 0 ? '−' : '') + String(Math.abs(r));
}

function initiationSection(cal: Calibration): ProvSection {
  const { initiation } = cal;
  const head = ['Feature', 'Bin', 'Coefficient'];
  const rows: string[][] = [];
  if (initiation.terms.length === 0) {
    rows.push([`Intercept only: ${coefText(initiation.intercept)}`]);
  }
  for (const term of initiation.terms) {
    term.bins.forEach((_, j) => {
      rows.push([
        FEATURE_LABEL[term.feature],
        binText(term.feature, term.bins, j),
        coefText(term.coef[j])
      ]);
    });
  }
  return {
    id: 'src-initiation',
    heading: 'Where new projects start',
    intro: cal.market ? [MARKET_INTRO_SENTENCE] : [],
    entries: [
      entry('src-initiation-model', 'Chance a parcel starts a project', initiation.provenance)
    ],
    tables: [{ caption: 'What raises or lowers the monthly chance', head, rows }]
  };
}

/**
 * Today's market (market-baseline 4.11, extended by funding-ui 4.12). Only called with a market
 * model. The "In force" lines and the slope entry follow `marketLevel`, never a level of its own.
 */
function marketSection(cal: Calibration, market: MarketModel): ProvSection {
  const { today, crossCheck, slope } = market;
  const level = marketLevel(cal);
  const line = (name: string, k: 'all' | 'private', inForce: string) =>
    `${name}: ${marketShare(cal, k)} of the average (log-odds ${coefText(today[k])}). ${
      level === k ? 'In force.' : inForce
    }`;
  const after = [
    line(
      'All starts',
      'all',
      "Not in force: today's public funding is modelled, so private starts run at their own level."
    ),
    // R-P5: as built, 'all' runs only when the data has no baseline funding (market.ts).
    line(
      'Private starts only',
      'private',
      'Not in force: this data has no public funding, so every start runs at one level.'
    ),
    ...(level === 'private' ? [MARKET_FUNDING_SENTENCE4] : []),
    `Cross-check, not used: the Controller's development model, on its cost and price indices, puts today's odds at ${formatPercent(Math.exp(crossCheck.logOdds))} of the 2007 to 2025 average (research or literature, tier 3).`
  ];
  const entries = [entry('src-market-today', "Today's level", today.provenance, { after })];
  if (level === 'private') {
    const { costCoefficient, priceCoefficient } = slope.crossChecks;
    entries.push(
      entry(
        'src-market-slope',
        "How strongly money moves a private project's odds",
        slope.provenance,
        {
          after: [
            "Closing a typical private project's whole uncovered cost returns its odds to the 2007 to 2025 average.",
            `Cross-checks, not used: the Controller's cost coefficient gives ${coefText(costCoefficient)}, its price coefficient ${coefText(priceCoefficient)}, as a log-odds shift per 100% of construction cost (research or literature, tier 3).`
          ]
        }
      )
    );
  }
  return {
    id: 'src-market',
    heading: "Today's market",
    intro: [MARKET_HOLD_SENTENCE],
    entries,
    tables: []
  };
}

const TERM_KEYS = Object.keys(TYPED_TERM_RANGES) as TermKey[];

/** MONEY_SOURCES entries the dialog names by what they are, not by their label. */
const MONEY_SOURCE_ENTRY = new Map<Provenance, { id: string; title: string }>([
  [PIPELINE_RECORDED, { id: 'src-money-pipeline', title: 'Projects already in the pipeline' }]
]);

/** Titles of the affordable model's values (C1), in C1's order; the stage tables come first. */
const AFFORDABLE_TITLE = {
  closingDays: 'Affordable projects: days from the bond award to construction',
  predevelopmentPerHome: "The City's predevelopment loan per home",
  acquisitionPerHome: 'What the City pays for a site, per home',
  gapPerHome: "The City's whole part per home",
  yearsToConstruction: 'Years from a site to construction',
  call: "The homes on a City call's site",
  siteDraw: 'Which lots a City call buys',
  own: "Sponsors' own projects",
  phaseGap: "Time between a site's affordable phases"
} as const satisfies Record<Exclude<keyof AffordableModel, 'transitions'>, string>;

/**
 * The affordable model's entries (money-page sec-design-about): a stage table's, then one per
 * value, each with its own provenance; a null site draw with `EVEN_SITE_DRAW`.
 */
function affordableEntries(a: AffordableModel): ProvEntry[] {
  const out: ProvEntry[] = [];
  for (const s of STAGE_ORDER) {
    const t = s === 'complete' || s === 'permitIssued' ? undefined : a.transitions[s];
    if (t) {
      out.push(
        entry(
          `src-money-affordable-stage-${s}`,
          `Affordable projects: time at ${inStageLabel(s)}`,
          t.provenance
        )
      );
    }
  }
  for (const key of Object.keys(AFFORDABLE_TITLE) as (keyof typeof AFFORDABLE_TITLE)[]) {
    const prov = key === 'siteDraw' && a.siteDraw === null ? EVEN_SITE_DRAW : a[key]!.provenance;
    out.push(entry(`src-money-affordable-${key}`, AFFORDABLE_TITLE[key], prov));
  }
  return out;
}

/**
 * The rounds' entries (money-page sec-design-about): one per programme with the odds on record
 * (none for one riding behind another: its odds are the other's), then one per setting.
 */
function roundsEntries(r: RoundsModel): ProvEntry[] {
  return [
    ...r.programmes.map((p) =>
      entry(`src-money-round-${p.pool}`, `Rounds: ${p.label}`, p.provenance, {
        after:
          p.rides?.how === 'behind'
            ? []
            : [`San Francisco won ${p.odds.awarded} of ${p.odds.decided}.`]
      })
    ),
    ...r.settings.list.map((x) =>
      entry(`src-money-setting-${x.id}`, `Round odds: ${x.label}`, x.provenance)
    )
  ];
}

/**
 * Public money (funding-ui 4.12, money-page U1): the sources of today's funding, of the affordable
 * model and the rounds, and of the finance model, after the three opening lines. Only with a
 * market model and baseline funding. A typed term (in `terms.custom`) is listed as custom in place
 * of its sourced entry; an unsourced term by its reason.
 */
function moneySection(cal: Calibration, terms: ResolvedTerms): ProvSection | null {
  const funding = cal.baselineFunding;
  if (!cal.market || !funding) return null;
  const entries: ProvEntry[] = funding.provenance.map((p, i) =>
    entry(
      `src-money-baseline-${i}`,
      `Today's funding: ${
        funding.pools[i]?.label ??
        (i === funding.pools.length ? 'income levels and sizes' : 'state money')
      }`,
      p
    )
  );
  if (cal.affordable) entries.push(...affordableEntries(cal.affordable));
  if (cal.rounds) entries.push(...roundsEntries(cal.rounds));
  if (cal.affordableRoutes) {
    entries.push(
      entry(
        'src-money-routes',
        'How fully funded affordable projects are approved',
        cal.affordableRoutes.provenance
      )
    );
  }
  const short = 'What a building is short';
  for (const p of PROTOTYPES) {
    entries.push(entry(`src-money-prototype-${p.id}`, `${short}: prototype ${p.id}`, p.provenance));
  }
  entries.push(
    entry(
      'src-money-binning',
      `${short}: which prototype a project is priced as`,
      PROTOTYPE_BINNING.provenance
    ),
    entry('src-money-land', `${short}: land`, LAND_PER_HOME.provenance)
  );
  const termLines: string[] = [];
  for (const key of TERM_KEYS) {
    const term = MARKET_TERMS[key];
    if (terms.custom.includes(key)) termLines.push(typedTermText(key));
    else if ('reason' in term) termLines.push(noSourcedValueText(term.reason));
    else {
      entries.push(
        entry(
          `src-money-term-${key}`,
          `Loan and guarantee terms: ${termTitle(key)}`,
          term.provenance
        )
      );
    }
  }
  entries.push(
    entry('src-money-draw', 'How a construction loan is drawn', DRAW_UP_FRONT.provenance, {
      after: [
        `Assumption: ${formatSourcePercent(DRAW_UP_FRONT.value)} of a construction loan drawn at the start, the rest evenly over construction, so a loan's or a guarantee's saving is counted on ${formatSourcePercent(AVERAGE_DRAWN.value)} of it.`
      ]
    }),
    entry('src-money-drawn', 'Average share of a loan that is out', AVERAGE_DRAWN.provenance)
  );
  MONEY_SOURCES.forEach((p, i) => {
    const named = MONEY_SOURCE_ENTRY.get(p);
    entries.push(entry(named?.id ?? `src-money-source-${i}`, named?.title ?? p.label, p));
  });
  return {
    id: 'src-money',
    heading: 'Public money',
    intro: [...MONEY_OPENING_LINES, ...termLines],
    entries,
    tables: []
  };
}

function sizeSection(cal: Calibration): ProvSection {
  const c = cal.choice;
  return {
    id: 'src-size',
    heading: 'How big new projects are',
    intro: [
      'A developer picks one of the lot’s buildings that zoning allows, most often the one ' +
        'worth most per its cost.'
    ],
    entries: c
      ? [
          entry('src-size-model', 'Which building a developer picks', c.provenance.choiceSpread),
          entry('src-size-costs', 'Building costs by type', c.provenance.anchors),
          entry('src-size-value', 'What homes sell or rent for', c.provenance.locationValue),
          entry('src-size-affordable', 'Fully affordable projects', c.provenance.affordableRule)
        ]
      : [],
    tables: []
  };
}

function revisionSection(cal: Calibration): ProvSection {
  const { revision } = cal;
  const rows = revision.at.map((a) => {
    const { edges, probs } = a.ratio;
    let shrink = 0;
    let grow = 0;
    probs.forEach((p, j) => {
      if (edges[j + 1] <= 1) shrink += p;
      if (edges[j] >= 1) grow += p;
    });
    return [inStageLabel(a.stage), pct(a.probability), pct(shrink), pct(grow)];
  });
  return {
    id: 'src-revision',
    heading: 'How projects change size',
    intro: [],
    entries: [entry('src-revision-model', 'Resizing before construction', revision.provenance)],
    tables: [
      {
        caption: 'Chance of a resize on entering each stage',
        head: ['On entering', 'Chance of a resize', 'Resized smaller', 'Resized larger'],
        rows
      }
    ]
  };
}

function pathwaySection(cal: Calibration): ProvSection {
  return {
    id: 'src-pathway',
    heading: 'Which approval path',
    intro: [PATHWAY_RULE_SENTENCE],
    entries: [
      entry('src-pathway-for-new', 'Approval path of a new project', cal.pathwayForNew.provenance),
      entry('src-ppa-share', 'Start at pre-application', cal.ppaShare.provenance)
    ],
    tables: [
      {
        caption: 'Shares of new projects by approval path',
        head: ['Approval path', 'Share of new projects', 'Of those, start at pre-application'],
        rows: PATHWAYS.map((p) => [
          PATHWAY_LABEL[p],
          pct(cal.pathwayForNew[p]),
          pct(cal.ppaShare[p])
        ])
      }
    ]
  };
}

/** The car model: its fitted parts, each parking figure's source, then its figures. */
function carsSection(cars: CarModel): ProvSection {
  const { parking } = cars;
  const cost = parking.costPerSpace;
  const costRows: string[][] = [];
  const COST_NAME = { surface: 'surface', podium: 'podium', belowGrade: 'below-grade' } as const;
  for (const k of ['surface', 'podium', 'belowGrade'] as const) {
    const v = cost?.[k];
    if (typeof v === 'number') {
      const dollars = parking.dollarsYear === null ? '' : ` (${parking.dollarsYear} dollars)`;
      costRows.push([`Cost per ${COST_NAME[k]} space${dollars}`, formatDollars(v)]);
    }
  }
  return {
    id: CARS_SECTION_ID,
    heading: 'The car model',
    intro: [],
    entries: [
      entry('src-cars-choice', 'Cars a household owns', cars.choice.provenance),
      entry('src-cars-moves', 'How often households move', cars.moves.provenance),
      entry('src-cars-new-homes', 'Who moves into new homes', cars.newHomes.provenance),
      ...parking.provenance.map((p, k) => entry(`src-cars-parking-${k}`, p.label, p))
    ],
    tables: [
      {
        caption: 'Figures the car model uses',
        head: ['Figure', 'Value'],
        rows: [
          ['Cars of a household with 3 or more', cars.threePlusMean.toFixed(2)],
          ['Parking spaces built per space used', String(parking.supplyOverUse)],
          ...costRows,
          ['Car choices refreshed every', `${cars.refreshMonths} months`]
        ]
      }
    ]
  };
}

/** The targets and the published estimates beside them (section 8). */
function targetsSection(
  score: Pick<TimelineScore, 'targets' | 'references'>,
  asOf: Day
): ProvSection {
  const targets = score.targets.map(({ target, deadline }) =>
    entry(`src-target-${target.id}`, target.label, {
      tier: 1,
      label: target.source.label,
      sources: [target.source],
      method: `Target: ${formatCount(target.units)} net new homes by ${formatDate(deadline)}.`
    })
  );
  const references = score.references.map((r) =>
    entry(`src-reference-${r.id}`, r.label, r.provenance, {
      after: [`Compared with: ${SERIES_NAME[MEASURE_SERIES[r.measure]]}`]
    })
  );
  return {
    id: 'src-targets',
    heading: 'Targets and published estimates',
    intro: [
      PLAN_EFFECT_SENTENCE,
      TWIN_RESIZE_SENTENCE,
      `Simulated counts start on ${formatDate(asOf)}.`
    ],
    entries: [...targets, ...references],
    tables: []
  };
}

function multiphaseSection(cal: Calibration, phasing: TimelineScore['phasing']): ProvSection {
  const { masters, enrichedMasters, phasesScheduled, phasesEstimated, unenriched } = phasing;
  const intro = [
    `${masters} multi-phase projects, of which ${enrichedMasters} have a published Development Agreement phasing plan (tier 1). ${phasesScheduled} phases are scheduled from those plans, and ${phasesEstimated} are estimated from past projects (tier 2).`,
    'How estimated phases are built:',
    'Phase size: the median completed building size.',
    'Start gaps: the typical gap between successive phases of past projects (below).',
    'At most one phase per parcel; extra units are spread over the existing phases.',
    PHASE_DELAY_SENTENCE
  ];
  if (unenriched.length > 0) intro.push(UNENRICHED_SENTENCE);
  const list = (caption: string, drawn: boolean) => {
    const rows = unenriched
      .filter((u) => u.drawn === drawn)
      .map((u) => [u.label ?? u.projectId, formatCount(u.units)]);
    return rows.length === 0
      ? []
      : [{ caption: `${caption} (${rows.length})`, head: ['Project', 'Homes'], rows }];
  };
  return {
    id: 'src-multiphase',
    heading: 'Multi-phase projects',
    intro,
    entries: [
      entry('src-phase-gap', 'Gap between phases', cal.phaseGap.provenance, {
        after: [PHASE_GAP_SENTENCE]
      })
    ],
    tables: [...list('Drawn as one footprint', true), ...list('Counted but not drawn', false)]
  };
}

/**
 * Sections 1-9 of the dialog, in spec order. Section 9 only when the score has multi-phase
 * projects; sections 2 and 8 only once a score exists. Section 10 is rendered separately
 * (`qualityRows`). Simulated counts start on the calibration's `asOf`. `terms` are the shown
 * levers' resolved market terms: Public money lists the typed ones and words its loss sentence
 * from `lossOnExit`.
 */
export function provenanceSections(
  cal: Calibration,
  score: TimelineScore | null,
  terms: ResolvedTerms = resolveTerms()
): ProvSection[] {
  const money = moneySection(cal, terms);
  const out: ProvSection[] = [
    {
      id: 'src-how-to-read',
      heading: 'How to read this',
      intro: [HOW_TO_READ_SENTENCE],
      entries: [],
      tables: [
        {
          caption: 'Kinds of evidence',
          head: ['Tier', 'Kind of evidence'],
          rows: ([0, 1, 2, 3, 4] as const).map((tier) => [String(tier), TIER_LABEL[tier]])
        }
      ]
    }
  ];
  if (score) {
    const { baseline } = score;
    out.push({
      id: 'src-actual',
      heading: 'Actual completions',
      intro: [],
      entries: [
        entry(
          'src-baseline',
          `Net homes completed since ${formatDate(baseline.since)}`,
          baseline.provenance
        )
      ],
      tables: []
    });
  }
  out.push(
    transitionsSection(cal),
    initiationSection(cal),
    ...(cal.market ? [marketSection(cal, cal.market)] : []),
    ...(money ? [money] : []),
    sizeSection(cal),
    revisionSection(cal),
    pathwaySection(cal),
    ...(cal.cars ? [carsSection(cal.cars)] : [])
  );
  if (score) {
    out.push(targetsSection(score, cal.asOf));
    if (score.phasing.masters > 0) out.push(multiphaseSection(cal, score.phasing));
  }
  return out;
}

/**
 * The assumptions without a run (About): provenanceSections(cal, null) (sections 1 and 3 to 7,
 * default terms) then targetsSection over M1_TARGETS (deadline RHNA_DEADLINE) and every REFERENCES
 * entry. Actual completions and multi-phase projects need a run and are only in /sim's dialog.
 */
export function modelSections(cal: Calibration): ProvSection[] {
  // No run, so no progress: the section reads only the target and its deadline.
  const targets = M1_TARGETS.map((target) => ({ target, deadline: RHNA_DEADLINE, fraction: [] }));
  return [
    ...provenanceSections(cal, null),
    targetsSection({ targets, references: REFERENCES }, cal.asOf)
  ];
}

/** Section 10 rows: one per `qualityRules` entry, in file order. */
export function qualityRows(file: ProjectsFile): {
  id: string;
  label: string;
  tierLabel: string;
  research: boolean;
  count: number;
}[] {
  return file.qualityRules.map((rule) => {
    const tier = rule.valueTier ?? rule.tier;
    return {
      id: rule.id,
      label: rule.label,
      tierLabel: TIER_LABEL[tier],
      research: tier >= 3,
      count: file.projects.filter((p) => p.quality.includes(rule.id)).length
    };
  });
}

/**
 * Fetches and validates `projects.json` (imported dynamically, so the validator stays out of the
 * first bundle). An invalid project is dropped silently (the worker already reported it), so the
 * result may fail a strict re-parse: do not re-validate it. A file-level violation rejects.
 */
export async function loadProjectsFile(url: string, fetchFn: typeof fetch): Promise<ProjectsFile> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`projects.json: HTTP ${res.status}`);
  const json: unknown = await res.json();
  const { parseProjectsFile } = await import('$lib/timelapse/projects');
  return parseProjectsFile(json, { onInvalid: () => {} });
}
