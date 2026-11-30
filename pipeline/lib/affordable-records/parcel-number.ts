/** The State workbook's parcel numbers, as the block-lots the City's lists use. */
import { lotsOf } from './city-lists';

const BLOCK = /BLOCK\s*(?:NO\.?\s*)?(\d+[A-Z]?)/;
const LOT = /LOTS?\s*(?:NO\.?\s*)?(\d+[A-Z]?)/;
const BLOCK_LOT = /^(\d{1,4}[A-Z]?)\s*[-/ ]\s*(\d{1,3}[A-Z]?)$/;
const LOT_ONLY = /^[-/]\s*(\d{1,3}[A-Z]?)$/;
const SEVEN = /^(\d{4})(\d{3})$/;

/**
 * The workbook's parcel number ('3721-120', '3721120', '6428-002, -003', 'Lot 7, Block 340') as
 * normalised block-lots, in the form of `lotsOf`. A form with no lot (a block alone) or an
 * ambiguous one reads as none.
 */
export function parcelLots(parcel: string | null): string[] {
  const t = (parcel ?? '').trim().toUpperCase();
  if (t === '') return [];
  const out = new Set<string>();
  const block = BLOCK.exec(t);
  if (block) {
    const lot = LOT.exec(t);
    if (lot) for (const l of lotsOf(block[1], lot[1])) out.add(l);
    return [...out];
  }
  let lastBlock: string | null = null;
  for (const raw of t.split(/[,;&]|\bAND\b/)) {
    const token = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = BLOCK_LOT.exec(token))) {
      lastBlock = m[1];
      for (const l of lotsOf(m[1], m[2])) out.add(l);
    } else if ((m = SEVEN.exec(token))) {
      lastBlock = m[1];
      for (const l of lotsOf(m[1], m[2])) out.add(l);
    } else if (lastBlock !== null && (m = LOT_ONLY.exec(token))) {
      for (const l of lotsOf(lastBlock, m[1])) out.add(l);
    }
  }
  return [...out];
}
