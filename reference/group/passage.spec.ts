import { describe, expect, it } from 'vitest';
import { plainText, textCheck, type Finding } from './findings';
import {
  PASSAGE_AROUND,
  PASSAGE_OPENING,
  PASSAGE_SIDE,
  documentText,
  locate,
  normalChars,
  passageOf
} from './passage';

const para = (tag: string, n: number): string =>
  `${tag} `.repeat(Math.ceil(n / (tag.length + 1))).slice(0, n);
const squash = (s: string): string => Array.from(s, normalChars).join('');

describe('passage', () => {
  it('takes the first occurrence of a repeated line', () => {
    const line = 'the board approved the tower on Mission Street';
    const paras = Array.from({ length: 12 }, (_, i) => `paragraph ${i} ` + para('filler', 1500));
    paras[2] = `lead in. ${line}. tail.`;
    paras[9] = `again ${line} again`;
    const text = paras.join('\n\n');
    const out = passageOf(text, line);
    expect(out).not.toBeNull();
    const second = out![out!.length - 1];
    expect(second).toContain('paragraph 1 ');
    expect(second).toContain('paragraph 3 ');
    expect(second).not.toContain('again');
    const hit = locate(text, line)!;
    expect(hit.start).toBe(text.indexOf(line));
  });

  it("reads a PDF's text by its blank lines and form feeds, layout spaces squeezed", () => {
    const page1 =
      'CITY  PLANNING   MOTION\n\n   The   Commission  approved\t the   project   at 100 Main St.   ';
    const page2 = '   Findings     follow\n\n    Second   page   text';
    const raw = Buffer.from(`${page1}\f${page2}\r\n`);
    const text = documentText(raw)!;
    expect(text).not.toMatch(/ {2}/);
    expect(text).not.toContain('\f');
    expect(text.split('\n\n')).toEqual([
      'CITY PLANNING MOTION',
      'The Commission approved the project at 100 Main St.',
      'Findings follow',
      'Second page text'
    ]);
    const out = passageOf(text, 'approved the project at 100 main st.');
    expect(out).toEqual([text]);
    expect(out![0]).not.toMatch(/ {2}/);
  });

  it('takes 2,000 characters each side of the line when no paragraph break is near', () => {
    const before = para('abcde', 6000);
    const line = 'the exact line quoted';
    const after = para('vwxyz', 6000 - line.length);
    const text = before + line + after;
    expect(text.length).toBeGreaterThan(PASSAGE_AROUND);
    const out = passageOf(text, line)!;
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(text.slice(0, PASSAGE_OPENING));
    expect(out[1]).toBe(text.slice(6000 - PASSAGE_SIDE, 6000 + line.length + PASSAGE_SIDE));
    expect(out[1].length).toBe(PASSAGE_SIDE * 2 + line.length);
  });

  it('sends the opening and the text around the line once where they overlap', () => {
    const line = 'a line near the start';
    const text = para('open', 600) + line + ' ' + para('rest', 3000) + '\n\n' + para('more', 8000);
    const out = passageOf(text, line)!;
    // The line's paragraph runs from the start: it is the opening and the text around the line at
    // once, sent whole as one piece, and the next paragraph is too long to grow into.
    expect(out).toEqual([para('open', 600) + line + ' ' + para('rest', 3000)]);
    expect(out[0].length).toBeGreaterThanOrEqual(PASSAGE_OPENING + 1);
  });

  it('grows by whole paragraphs, one before and one after in turn, within 4,000 characters', () => {
    const sizes = [2000, 1000, 400, 1000, 2000];
    const paras = sizes.map((n, i) => `P${i}`.padEnd(n, 'x'));
    paras[2] = 'P2 the held line ' + 'y'.repeat(380);
    const lead = para('lead', 3000);
    const text = [lead, ...paras, para('tail', 3000)].join('\n\n');
    const out = passageOf(text, 'the held line')!;
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(text.slice(0, PASSAGE_OPENING));
    const piece = out[1];
    expect(piece).toContain('P1');
    expect(piece).toContain('P3');
    expect(piece).not.toContain('P0');
    expect(piece).not.toContain('P4');
    expect(piece.length).toBeLessThanOrEqual(PASSAGE_AROUND);
    expect(piece.startsWith('P1')).toBe(true);
    expect(piece.endsWith('x')).toBe(true);
  });

  it("gives no passage for a line the text does not hold, and none for a PDF's bytes", () => {
    expect(passageOf('some text', 'other words')).toBeNull();
    expect(locate('some text', 'other words')).toBeNull();
    expect(documentText(Buffer.from('%PDF-1.7 ...'))).toBeNull();
  });

  it('makes paragraphs of block tags and keeps entities as the text check reads them', () => {
    const html = Buffer.from(
      '<style>p{x:y}</style><h1>Title</h1><p>One &amp; two</p><div>Three<br>four <b>bold</b>' +
        '<!-- hidden --></div><ul><li>item a</li><li>item b</li></ul><script>var a;</script>' +
        '<p>&ldquo;Quoted&rdquo; &#8212; done</p>'
    );
    const text = documentText(html)!;
    expect(text.split('\n\n')).toEqual([
      'Title',
      'One & two',
      'Three',
      'four bold',
      'item a',
      'item b',
      '“Quoted” — done'
    ]);
    expect(text).not.toContain('hidden');
    expect(text).not.toContain('var a');
    expect(plainText(html)!.replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''));
  });

  it('places every line the text check finds, at its first occurrence', () => {
    const html = Buffer.from(
      '<p>The 1<sup>st</sup> phase &amp;rsquo; opens on the <a href="/x">boulevard</a>, then ' +
        'the con\u00adstruction of the Tower&rsquo;s base &ndash; later.</p>' +
        '<p>The 1<sup>st</sup> phase opens again.</p>'
    );
    const bytes = new Map([['h', html]]);
    const quotes = [
      'The 1st phase',
      'opens on the boulevard, then',
      "the Tower's base - later",
      'THE CONSTRUCTION OF THE TOWER',
      'phase opens again'
    ];
    const text = documentText(html)!;
    for (const quote of quotes) {
      const f = { document: { text: null, sha256: 'h' }, quote } as unknown as Finding;
      expect(textCheck(f, (h) => bytes.get(h) ?? null)).toBe('found');
      const hit = locate(text, quote);
      expect(hit).not.toBeNull();
      expect(squash(text.slice(hit!.start, hit!.end))).toBe(squash(quote));
    }
    const first = locate(text, 'The 1st phase')!;
    expect(first.start).toBe(0);
  });
});
