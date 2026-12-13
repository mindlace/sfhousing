/**
 * The passage of a document around a finding's line, taken from the document's text without a
 * model: the line is placed as the text check places it, the paragraphs that hold it are taken and
 * grown by whole paragraphs, and the document's opening goes with it.
 */

/** The most characters the passage's paragraphs may reach by growing. */
export const PASSAGE_AROUND = 4000;
/** The characters of the document's opening. */
export const PASSAGE_OPENING = 1000;
/** The characters each side of the line when its own paragraphs pass `PASSAGE_AROUND`. */
export const PASSAGE_SIDE = 2000;

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  // Typographic marks, which pages write as entities as often as not.
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  ndash: '–',
  mdash: '—'
};

export function decode(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] === '#') {
      const n =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    return NAMED[body.toLowerCase()] ?? all;
  });
}

/**
 * One character's part of the text check's normal form: lower case, quotes and dashes plain, soft
 * hyphen and white space dropped ('' when dropped).
 */
export function normalChars(c: string): string {
  return c
    .toLowerCase()
    .replace(/­/g, '')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, '');
}

const BLOCK = 'p|div|br|li|tr|table|h[1-6]|section|article|blockquote';

/**
 * null for a PDF's bytes; otherwise the text with comments, scripts and styles gone, a block tag a
 * paragraph break, any other tag a space, entities decoded; then line breaks and form feeds made
 * paragraph breaks and white space squeezed.
 */
export function documentText(bytes: Buffer): string | null {
  if (bytes.subarray(0, 4).toString('latin1') === '%PDF') return null;
  const s = bytes
    .toString('utf8')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(new RegExp(`</?(?:${BLOCK})\\b[^>]*>`, 'gi'), '\n\n')
    .replace(/<\/?[a-zA-Z!?][^>]*>/g, ' ');
  return decode(s)
    .replace(/\r\n?/g, '\n')
    .replace(/\f/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The first occurrence of quote in text, white space and case ignored as the text check ignores
 * them, as offsets into text; null when absent.
 */
export function locate(text: string, quote: string): { start: number; end: number } | null {
  const want = Array.from(quote, normalChars).join('');
  if (want === '') return null;
  let have = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const c of text) {
    const n = normalChars(c);
    for (let k = 0; k < n.length; k++) {
      starts.push(at);
      ends.push(at + c.length);
    }
    have += n;
    at += c.length;
  }
  const i = have.indexOf(want);
  if (i < 0) return null;
  return { start: starts[i], end: ends[i + want.length - 1] };
}

/** One or two pieces in document order; null when the line is not found. */
export function passageOf(text: string, quote: string): string[] | null {
  const hit = locate(text, quote);
  if (!hit) return null;
  const paras: { start: number; end: number }[] = [];
  let from = 0;
  for (const m of text.matchAll(/\n[ \t]*\n\s*/g)) {
    paras.push({ start: from, end: m.index });
    from = m.index + m[0].length;
  }
  paras.push({ start: from, end: text.length });
  let i = paras.findIndex((p) => hit.start < p.end || p === paras[paras.length - 1]);
  let j = paras.findIndex((p, k) => k >= i && (hit.end <= p.end || k === paras.length - 1));
  if (i < 0) i = 0;
  if (j < 0) j = paras.length - 1;

  let start = paras[i].start;
  let end = paras[j].end;
  if (end - start > PASSAGE_AROUND) {
    start = Math.max(0, hit.start - PASSAGE_SIDE);
    end = Math.min(text.length, hit.end + PASSAGE_SIDE);
  } else {
    for (;;) {
      let took = false;
      if (i > 0 && paras[j].end - paras[i - 1].start <= PASSAGE_AROUND) {
        i--;
        took = true;
      }
      if (j < paras.length - 1 && paras[j + 1].end - paras[i].start <= PASSAGE_AROUND) {
        j++;
        took = true;
      }
      if (!took) break;
    }
    start = paras[i].start;
    end = paras[j].end;
  }
  if (start <= PASSAGE_OPENING) return [text.slice(0, Math.max(PASSAGE_OPENING, end))];
  return [text.slice(0, PASSAGE_OPENING), text.slice(start, end)];
}
