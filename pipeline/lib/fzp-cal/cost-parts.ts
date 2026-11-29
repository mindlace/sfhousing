import {
  PROTOTYPES as SHIPPED_PROTOTYPES,
  type Prototype
} from '../../../src/lib/sim/finance/prototypes';
import {
  NEUTRAL_COST_PARTS,
  type CostPart,
  type CostParts
} from '../../../src/lib/sim/choice/types';
import type { Provenance } from '../../../src/lib/timelapse/types';
import { parseCostPartsFile } from '../../enrichment/cost-parts-schema';
import type { CalOutput } from './calibrate';

/** The four parts, in `choice.parts` order. */
export const PART_IDS = ['materials', 'labour', 'city-fees', 'soft-costs'] as const;

export interface NotSplit {
  name: string;
  why: string;
  tier: Provenance['tier'];
  sources: { label: string; url: string }[];
}

const BLS = {
  label:
    'BLS Bulletin 1892, Labor and Material Requirements for Private Multifamily Housing ' +
    'Construction (1976; data 1971)',
  url: 'https://fraser.stlouisfed.org/files/docs/publications/bls/bls_1892_1976.pdf'
};

/** Candidates for a split of soft costs that no source supports for San Francisco today. */
export const NOT_SPLIT: readonly NotSplit[] = Object.freeze([
  Object.freeze({
    name: 'financing during construction',
    why: 'only a share of 5% to 6% of total cost, inferred from two studies; no official San Francisco figure',
    tier: 2,
    sources: Object.freeze([
      {
        label:
          'AEI, Peter and Pinto, "Housing Supply Is Not Primarily a Financing Problem", May 2026, ' +
          'footnote 12, PDF p. 11',
        url: 'https://cosm.aei.org/wp-content/uploads/2026/06/Housing-Supply-Is-Not-Primarily-a-Financing-Problem.pdf'
      },
      {
        label: 'Terner Center, "Making It Pencil", December 2023, p. 12 (8.5% construction loan)',
        url: 'https://ternercenter.berkeley.edu/wp-content/uploads/2023/12/Making-It-Pencil-December-2023.pdf'
      }
    ]) as NotSplit['sources']
  }),
  Object.freeze({
    name: 'contractor overhead and profit',
    why: 'only the national split of 1971, 24.8% of contract cost; nothing for San Francisco today',
    tier: 1,
    sources: Object.freeze([BLS]) as NotSplit['sources']
  }),
  Object.freeze({
    name: 'insurance',
    why: "an official figure, 5,000 a home, only in the Controller's 2023 review, not in the 2026 table",
    tier: 1,
    sources: Object.freeze([
      {
        label:
          'Controller, "Inclusionary Housing: Triennial Review of Economic Feasibility, 2023", p. 14',
        url: 'https://www.sf.gov/sites/default/files/2023-06/Triennial%20Economic%20Feasibilty%20Report%202023.pdf'
      }
    ]) as NotSplit['sources']
  })
]) as readonly NotSplit[];

const PROTOTYPE_IDS = ['A', 'B', 'C', 'D', 'E'] as const;

/**
 * K1: the cost parts of a home. Reads the parsed `pipeline/enrichment/cost-parts.json`; an absent
 * file reads as one part, `soft-costs`, with share 1 for every prototype.
 */
export function fitCostParts(raw: unknown): CostParts {
  if (raw === undefined) return NEUTRAL_COST_PARTS;
  const f = parseCostPartsFile(raw, 'cost-parts.json');
  const { materials, labour } = f.hardSplit;
  const review = { label: f.source.label, url: f.source.url };
  const basis = { label: f.hardSplit.basis.label, url: f.hardSplit.basis.url };
  const cross = { label: f.hardSplit.crossCheck.label, url: f.hardSplit.crossCheck.url };
  const hardMethod = (share: number) =>
    `Hard costs from page ${f.source.page} over the sum of the three rows, times ${share}, ` +
    `the Controller's cost-index blend (slide 30), cross-checked by the 1971 split (61/39); ` +
    `no source splits San Francisco hard cost by part today, and none by building type.`;
  const part = (
    id: string,
    label: string,
    tier: Provenance['tier'],
    sources: { label: string; url: string }[],
    method: string
  ): CostPart => ({ id, label, provenance: { tier, label, sources, method } });
  const notSplit = NOT_SPLIT.map((n) => `Not split out: ${n.name}: ${n.why}.`).join(' ');
  const parts: CostPart[] = [
    part(
      'materials',
      'Materials: 60% of hard cost (inferred)',
      2,
      [review, basis, cross],
      hardMethod(materials)
    ),
    part(
      'labour',
      'Labour: 40% of hard cost (inferred)',
      2,
      [review, basis, cross],
      hardMethod(labour)
    ),
    part(
      'city-fees',
      "City fees: the Controller's impact fees",
      1,
      [review],
      `Impact fees over the sum of the three rows, page ${f.source.page}.`
    ),
    part(
      'soft-costs',
      "Soft costs: the Controller's other soft costs",
      1,
      [review, ...NOT_SPLIT.flatMap((n) => n.sources)],
      `Other soft costs over the sum of the three rows, page ${f.source.page}; it holds design ` +
        `and consultants, financing during construction, insurance and the developer's fee, ` +
        `which the source does not separate. ${notSplit}`
    )
  ];
  const shares = {} as CostParts['shares'];
  for (const id of PROTOTYPE_IDS) {
    const r = f.rows[id];
    const t = r.hardCosts + r.impactFees + r.otherSoftCosts;
    const h = r.hardCosts / t;
    shares[id] = [materials * h, labour * h, r.impactFees / t, r.otherSoftCosts / t];
  }
  return { parts, shares };
}

/** The total the Controller's report prints for prototype E; its three rows sum to 30,000 more. */
const PRINTED_E_TOTAL = 929_700;
const dollars = (n: number) => n.toLocaleString('en-US');

const firstAnchors = (out: CalOutput) =>
  out.calibration.choice?.prices[0]?.value.anchors as
    Record<string, { costPerHome: number; valuePerHome: number } | undefined> | undefined;

const partsOf = (out: CalOutput): CostParts =>
  (out.calibration.choice?.parts as CostParts | undefined) ?? NEUTRAL_COST_PARTS;

const anchorIds = (out: CalOutput): string[] =>
  Object.keys(out.calibration.choice?.prices[0]?.value.anchors ?? {});

/** The calibration's cost parts as report lines: shares per prototype, each part, what has no source. */
export function costPartsReport(out: CalOutput): string[] {
  const { parts, shares } = partsOf(out);
  const lines = [
    `| Prototype | ${parts.map((p) => p.id).join(' | ')} |`,
    `| --- | ${parts.map(() => '---').join(' | ')} |`
  ];
  for (const id of anchorIds(out)) {
    const row = (shares as Record<string, number[] | undefined>)[id] ?? [];
    lines.push(`| ${id} | ${row.map((s) => s.toFixed(4)).join(' | ')} |`);
  }
  lines.push('');
  for (const p of parts) lines.push(`- ${p.id}: ${p.label}, tier ${p.provenance.tier}`);
  const e = firstAnchors(out)?.E;
  if (e) {
    lines.push(
      '',
      `E: anchor cost per home ${dollars(e.costPerHome)}; printed total ` +
        `${dollars(PRINTED_E_TOTAL)}, ${dollars(e.costPerHome - PRINTED_E_TOTAL)} lower.`
    );
  }
  lines.push('', 'What has no source:');
  for (const n of NOT_SPLIT) lines.push(`- ${n.name}: ${n.why}, tier ${n.tier}`);
  lines.push('- a split of hard cost by building type');
  return lines;
}

/** Prototype E's provenance must say the report's printed total differs from its rows. */
export function prototypeEProblems(prototypes: readonly Prototype[]): string[] {
  const e = prototypes.find((p) => p.id === 'E');
  if (e && !e.provenance.method.includes(dollars(PRINTED_E_TOTAL))) {
    return [
      `prototype E provenance does not say the printed total ${dollars(PRINTED_E_TOTAL)} differs`
    ];
  }
  return [];
}

/** One sentence per broken rule of the cost parts, each starting with its path. */
export function costPartsProblems(out: CalOutput): string[] {
  const problems: string[] = [];
  const { parts, shares } = partsOf(out);
  const split = parts.length > 1;
  if (!split && out.profile === 'live') {
    problems.push(
      'choice.parts is the neutral reading, one part soft-costs with share 1: ' +
        'cost-parts.json was not read'
    );
  }
  for (const p of parts) {
    if (!/^[a-z-]{1,24}$/.test(p.id)) {
      problems.push(`choice.parts id ${p.id} is not lower-case letters and hyphens, 1 to 24 long`);
    }
  }
  if (parts.length > 8) problems.push(`choice.parts has ${parts.length} parts, more than eight`);
  const ids = parts.slice(0, 4).map((p) => p.id);
  if (split && (ids.length !== 4 || ids.some((id, i) => id !== PART_IDS[i]))) {
    problems.push(
      `choice.parts begins ${ids.join(', ') || 'with no part'}, not the four parts ` +
        `${PART_IDS.join(', ')} in that order`
    );
  }
  const anchors = anchorIds(out);
  const rows = shares as Record<string, number[] | undefined>;
  for (const id of anchors) {
    const row = rows[id];
    if (!row) {
      problems.push(`choice.parts.shares.${id} is missing`);
      continue;
    }
    if (row.length !== parts.length) {
      problems.push(`choice.parts.shares.${id} has ${row.length} shares for ${parts.length} parts`);
      continue;
    }
    if (row.some((x) => !(x >= 0))) {
      problems.push(`choice.parts.shares.${id} has a share below 0`);
    }
    const sum = row.reduce((a, b) => a + b, 0);
    if (!(Math.abs(sum - 1) <= 1e-9)) {
      problems.push(`choice.parts.shares.${id} sums to ${Number(sum.toPrecision(6))}, not 1`);
    }
    if (split && row.length >= 4 && !(Math.abs(row[0] / row[1] - 1.5) <= 1e-9)) {
      problems.push(
        `choice.parts.shares.${id} materials to labour is ${row[0] / row[1]} to 1, not 1.5 to 1`
      );
    }
  }
  for (const id of Object.keys(rows)) {
    if (!anchors.includes(id)) problems.push(`choice.parts.shares.${id} is not an anchor`);
  }
  const anchorE = firstAnchors(out)?.E;
  const protoE = SHIPPED_PROTOTYPES.find((p) => p.id === 'E');
  if (protoE && anchorE) {
    const value = protoE.costPerHome - protoE.shortfallPerHome;
    if (anchorE.costPerHome !== protoE.costPerHome || anchorE.valuePerHome !== value) {
      problems.push(
        `choice.prices[0].anchors.E has cost ${anchorE.costPerHome} and value ` +
          `${anchorE.valuePerHome}, not prototype E's ${protoE.costPerHome} and ${value}`
      );
    }
  }
  problems.push(...prototypeEProblems(SHIPPED_PROTOTYPES));
  if (!split) return problems;
  const part = (id: string) => parts.find((p) => p.id === id);
  for (const id of ['materials', 'labour']) {
    const p = part(id);
    if (!p) continue;
    if (p.provenance.tier !== 2 || !p.label.toLowerCase().includes('inferred')) {
      problems.push(`choice.parts ${id} is not tier 2 labelled inferred`);
    }
  }
  for (const id of ['city-fees', 'soft-costs']) {
    const p = part(id);
    if (p && p.provenance.tier !== 1) problems.push(`choice.parts ${id} is not tier 1`);
  }
  parts.slice(4).forEach((p) => {
    if (p.provenance.tier > 1) problems.push(`choice.parts ${p.id} is below tier 1`);
  });
  const soft = part('soft-costs');
  if (soft) {
    const missing = ['design', 'financing', 'insurance', "developer's fee"].filter(
      (w) => !soft.provenance.method.includes(w)
    );
    if (missing.length) {
      problems.push(`choice.parts soft-costs method does not name ${missing.join(', ')}`);
    }
  }
  return problems;
}
