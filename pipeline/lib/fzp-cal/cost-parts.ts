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

const PROTOTYPES = ['A', 'B', 'C', 'D', 'E'] as const;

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
  for (const id of PROTOTYPES) {
    const r = f.rows[id];
    const t = r.hardCosts + r.impactFees + r.otherSoftCosts;
    const h = r.hardCosts / t;
    shares[id] = [materials * h, labour * h, r.impactFees / t, r.otherSoftCosts / t];
  }
  return { parts, shares };
}

export function costPartsReport(_out: CalOutput): string[] {
  return [];
}

export function costPartsProblems(_out: CalOutput): string[] {
  return [];
}
