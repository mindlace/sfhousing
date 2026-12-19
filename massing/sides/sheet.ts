import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { Pt, Ring } from '../geom/frame';
import type { Population } from '../population/types';
import { SIDES, labelSides } from './label';
import { patternOf, type LotPattern } from './patterns';
import type { LabelledLot, Side, SideLabel } from './types';

/** Where sheets and their readings are kept. */
export const SIDES_DIR: string = resolve(import.meta.dirname, '..', 'data', 'sides');
export const sheetPath = (made: string): string => join(SIDES_DIR, `${made}-sheet.json`);

/** A lot's sheet of side labels: lots of group 0's library, drawn for a reader's eye. */
export const SHEET_LOTS = 60;

/** The patterns taken first, up to SPECIAL_EACH of each; mid-block lots fill the rest. */
const SPECIAL_PATTERNS: readonly LotPattern[] = ['corner', 'through', 'curved', 'flag', 'fallback'];
const SPECIAL_EACH = 10;
export const SIDE_LABELS: readonly SideLabel[] = ['street', 'side', 'rear'];

const hashOf = (seed: number, id: string): string =>
  createHash('sha256').update(`${seed}:${id}`).digest('hex');

/**
 * 60 lots of group 0's library, that is buildings of groups 1 to 4 (never group 0's hidden
 * lots: SIDES is tuned on this sheet): corner, through, curved, flag and fallback lots taken
 * first (up to 10 each, by the hash of seed and id), mid-block lots fill the rest, spread over
 * the four size bands. Ordered by the hash, so patterns come mixed.
 */
export function sheetLots(pop: Population, seed: number): { lotId: string; pattern: LotPattern }[] {
  const byPattern = new Map<LotPattern, { lotId: string; band: number; key: string }[]>();
  for (const b of pop.buildings) {
    if (b.group === 0) continue;
    const pattern = patternOf(labelSides(b.lot));
    const list = byPattern.get(pattern) ?? [];
    list.push({ lotId: b.lot.id, band: b.band, key: hashOf(seed, b.lot.id) });
    byPattern.set(pattern, list);
  }
  const ordered = (pattern: LotPattern) =>
    (byPattern.get(pattern) ?? []).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const chosen: { lotId: string; pattern: LotPattern; key: string }[] = [];
  const left: { lotId: string; pattern: LotPattern; key: string }[] = [];
  for (const pattern of SPECIAL_PATTERNS) {
    ordered(pattern).forEach((lot, k) =>
      (k < SPECIAL_EACH ? chosen : left).push({ lotId: lot.lotId, pattern, key: lot.key })
    );
  }
  chosen.splice(SHEET_LOTS);

  // mid-block lots take the places left, one band after another, each band in hash order
  const bands = [0, 1, 2, 3].map((band) => ordered('mid-block').filter((lot) => lot.band === band));
  const taken = new Set<string>();
  for (let round = 0; chosen.length < SHEET_LOTS; round++) {
    let any = false;
    for (const band of bands) {
      if (round < band.length && chosen.length < SHEET_LOTS) {
        chosen.push({ lotId: band[round].lotId, pattern: 'mid-block', key: band[round].key });
        taken.add(band[round].lotId);
        any = true;
      }
    }
    if (!any) break;
  }
  // too few mid-block lots: more of the other patterns, in hash order
  left.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const lot of left) if (chosen.length < SHEET_LOTS) chosen.push(lot);

  return chosen
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ lotId, pattern }) => ({ lotId, pattern }));
}

/** Colour-blind safe (Okabe and Ito); each label also has its own dash and its own word. */
const LABEL_STYLE: Record<SideLabel, { colour: string; dash: string }> = {
  street: { colour: '#d55e00', dash: '' },
  side: { colour: '#0072b2', dash: '14 8' },
  rear: { colour: '#007a5a', dash: '5 5' }
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CANVAS_PX = 900;
const PAD_M = 22;
const num = (n: number): string => n.toFixed(1);

/** The point halfway along a side's path, and where its outward normal leaves it. */
function midOf(side: Side): Pt {
  let total = 0;
  for (let k = 0; k + 1 < side.path.length; k++)
    total += Math.hypot(
      side.path[k + 1][0] - side.path[k][0],
      side.path[k + 1][1] - side.path[k][1]
    );
  let remaining = total / 2;
  for (let k = 0; k + 1 < side.path.length; k++) {
    const [a, b] = [side.path[k], side.path[k + 1]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (remaining <= length && length > 0) {
      const t = remaining / length;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= length;
  }
  return side.path[0];
}

/**
 * One picture: the lot outlined, each side drawn in its label's colour, dash and named in words
 * beside it (S1 street, S2 side, …), nearby parcels light grey. The frame is the lot's own, its
 * front at the bottom, never north-up. The building is not drawn: the labels are judged from the
 * lot and the streets between the parcels alone.
 */
export function sideSheetHtml(l: LabelledLot, nearby: readonly Ring[]): string {
  const pattern = patternOf(l);
  const points = l.lot.outer;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs) - PAD_M;
  const maxY = Math.max(...ys) + PAD_M;
  const span = Math.max(Math.max(...xs) + PAD_M - minX, maxY - (Math.min(...ys) - PAD_M));
  const scale = CANVAS_PX / span;
  const px = (p: Pt): string => `${num((p[0] - minX) * scale)},${num((maxY - p[1]) * scale)}`;
  const polygon = (ring: Ring): string => `M${ring.map(px).join('L')}Z`;

  const parcels = nearby
    .map((ring) => `<path d="${polygon(ring)}" fill="#e3e3e3" stroke="#fff" stroke-width="2"/>`)
    .join('\n');
  const lotShape = `<path d="${l.lot.rings.map(polygon).join('')}" fill="#fffbe6" fill-rule="evenodd" stroke="#888" stroke-width="1"/>`;
  const strokes = l.sides
    .map((side) => {
      const style = LABEL_STYLE[side.label];
      const dash = style.dash ? ` stroke-dasharray="${style.dash}"` : '';
      return `<polyline points="${side.path.map(px).join(' ')}" fill="none" stroke="${style.colour}" stroke-width="7" stroke-linecap="butt"${dash}/>`;
    })
    .join('\n');
  const names = l.sides
    .map((side) => {
      const mid = midOf(side);
      const out = 9 / scale + 3;
      const at: Pt = [mid[0] + side.normal[0] * out, mid[1] + side.normal[1] * out];
      const anchor = side.normal[0] > 0.5 ? 'start' : side.normal[0] < -0.5 ? 'end' : 'middle';
      const [x, y] = px(at).split(',');
      return (
        `<text x="${x}" y="${y}" text-anchor="${anchor}" ` +
        `dominant-baseline="middle" fill="${LABEL_STYLE[side.label].colour}">` +
        `S${side.index + 1} ${side.label}</text>`
      );
    })
    .join('\n');
  const legend = SIDE_LABELS.map((label) => {
    const style = LABEL_STYLE[label];
    const dash = style.dash ? ` stroke-dasharray="${style.dash}"` : '';
    return (
      `<span class="key"><svg width="60" height="14"><line x1="0" y1="7" x2="60" y2="7" ` +
      `stroke="${style.colour}" stroke-width="7"${dash}/></svg>${label}</span>`
    );
  }).join('');
  const frameNote = l.lot.frameFallback
    ? 'No side faced a street: the longest side stands for the street, at the bottom.'
    : 'Frame: the lot turned to face its street, the front at the bottom; not north-up.';
  const scaleM = span > 120 ? 20 : 10;

  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${escapeHtml(l.lot.id)}</title>\n` +
    '<style>body{margin:0;background:#fff;color:#1a1a1a;font:600 22px/1.3 system-ui,sans-serif}' +
    'header{padding:10px 20px}.key{margin-right:28px;white-space:nowrap}.key svg{vertical-align:middle;margin-right:8px}' +
    'small{display:block;font:400 17px/1.3 system-ui,sans-serif}' +
    'svg.map{display:block;margin:0 auto;border:1px solid #ccc}svg.map text{font:700 26px system-ui,sans-serif;' +
    'paint-order:stroke;stroke:#fff;stroke-width:6px}</style>\n</head>\n<body>\n' +
    `<header>${escapeHtml(l.lot.id)} · ${pattern} · ${l.sides.length} sides<small>${frameNote}</small>` +
    `<div>${legend}</div></header>\n` +
    `<svg class="map" width="${CANVAS_PX}" height="${CANVAS_PX}" viewBox="0 0 ${CANVAS_PX} ${CANVAS_PX}">\n` +
    `<rect width="${CANVAS_PX}" height="${CANVAS_PX}" fill="#fff"/>\n${parcels}\n${lotShape}\n${strokes}\n${names}\n` +
    `<line x1="20" y1="${CANVAS_PX - 20}" x2="${num(20 + scaleM * scale)}" y2="${CANVAS_PX - 20}" stroke="#000" stroke-width="4"/>` +
    `<text x="${num(30 + scaleM * scale)}" y="${CANVAS_PX - 20}" dominant-baseline="middle" style="font-size:20px">${scaleM} m</text>\n` +
    '</svg>\n</body>\n</html>\n'
  );
}

export interface SidesSheet {
  made: string;
  seed: number;
  rules: typeof SIDES;
  /** sha256 of every lot's id and side labels in order (labelsDigest); absent in older sheets. */
  labelsDigest?: string;
  lots: { lotId: string; pattern: LotPattern; sides: SideLabel[] }[];
}

/** sha256 of every lot's id and side labels, in the sheet's order: what the sheet shows. */
export const labelsDigest = (lots: SidesSheet['lots']): string =>
  createHash('sha256')
    .update(JSON.stringify(lots.map((lot) => [lot.lotId, lot.sides])))
    .digest('hex');

export interface SidesReadingLine {
  lot: string;
  /** `side` is the k of the sheet's S<k> (counted from 1); `label` what the reader says it is. */
  wrong: { side: number; label: SideLabel }[];
  note: string;
}

const LINE = /^lot-0*(\d+):\s*(.*)$/;
const CORRECTION = /^S(\d+)=([A-Za-z-]+)\s*,?\s*/;

/**
 * 'lot-<n>: ok' or 'lot-<n>: wrong S<k>=<label>[, …] <note>', one a lot, every lot once; blank
 * lines are skipped. Anything else is refused, naming the lot or the line.
 */
export function parseSidesReading(text: string, sheet: SidesSheet): SidesReadingLine[] {
  const given = new Map<string, SidesReadingLine>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (!line) continue;
    const match = LINE.exec(line);
    if (!match) throw new Error(`not a reading line: ${line.slice(0, 80)}`);
    const number = Number(match[1]);
    const lot = `lot-${number}`;
    if (number < 1 || number > sheet.lots.length)
      throw new Error(`${lot} is not a lot of this sheet`);
    if (given.has(lot)) throw new Error(`${lot} is given more than once`);
    const rest = match[2].trim();
    if (rest === 'ok' || /^ok\s/.test(rest)) {
      given.set(lot, { lot, wrong: [], note: rest.slice(2).trim() });
      continue;
    }
    if (!/^wrong\s/.test(rest))
      throw new Error(`${lot} is neither ok nor wrong: ${rest.slice(0, 60)}`);
    let tail = rest.slice('wrong'.length).trim();
    const wrong: SidesReadingLine['wrong'] = [];
    for (let found = CORRECTION.exec(tail); found; found = CORRECTION.exec(tail)) {
      const side = Number(found[1]);
      const label = found[2] as SideLabel;
      if (!SIDE_LABELS.includes(label))
        throw new Error(`${lot}: ${found[2]} is not street, side or rear`);
      if (side < 1 || side > sheet.lots[number - 1].sides.length)
        throw new Error(`${lot} has no side S${side}`);
      if (sheet.lots[number - 1].sides[side - 1] === label)
        throw new Error(`${lot}: S${side} is ${label} on the sheet already`);
      if (wrong.some((w) => w.side === side)) throw new Error(`${lot}: S${side} is given twice`);
      wrong.push({ side, label });
      tail = tail.slice(found[0].length);
    }
    if (wrong.length === 0) throw new Error(`${lot} is wrong but names no side as S<k>=<label>`);
    given.set(lot, { lot, wrong, note: tail.trim() });
  }
  const missing = sheet.lots.map((_, k) => `lot-${k + 1}`).filter((lot) => !given.has(lot));
  if (missing.length) throw new Error(`no reading for ${missing.join(', ')}`);
  return sheet.lots.map((_, k) => given.get(`lot-${k + 1}`)!);
}

/** At most this many of the sheet's lots may be read wrong. */
export const SIDES_WRONG_MAX = 3;

/**
 * Lots by pattern, lots wrong by pattern, each wrong lot with its note, and a last line PASS when
 * at most 3 of the sheet's lots are wrong, else FAIL.
 */
export function sidesReport(sheet: SidesSheet, reading: SidesReadingLine[]): string {
  const patterns = [...new Set(sheet.lots.map((lot) => lot.pattern))].sort();
  const wrongLots = reading.filter((line) => line.wrong.length > 0);
  const count = (lines: readonly SidesReadingLine[], pattern: LotPattern): number =>
    lines.filter((line) => sheet.lots[Number(line.lot.slice(4)) - 1].pattern === pattern).length;
  const lines = [
    `sheet ${sheet.made}, seed ${sheet.seed}, ${sheet.lots.length} lots`,
    `lots by pattern: ${patterns.map((p) => `${p} ${count(reading, p)}`).join(', ')}`,
    `wrong by pattern: ${patterns.map((p) => `${p} ${count(wrongLots, p)}`).join(', ')}`
  ];
  for (const line of wrongLots) {
    const lot = sheet.lots[Number(line.lot.slice(4)) - 1];
    // eslint-disable-next-line no-control-regex
    const note = line.note.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
    const says = line.wrong.map((w) => `S${w.side}=${w.label}`).join(', ');
    lines.push(`${line.lot} (${lot.lotId}, ${lot.pattern}): ${says}${note ? ` ${note}` : ''}`);
  }
  lines.push(
    `${wrongLots.length} of ${sheet.lots.length} lots wrong (at most ${SIDES_WRONG_MAX} allowed)`
  );
  lines.push(wrongLots.length <= SIDES_WRONG_MAX ? 'PASS' : 'FAIL');
  return lines.join('\n');
}
