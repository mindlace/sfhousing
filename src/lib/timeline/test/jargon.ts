import { expect } from 'vitest';

const JARGON = [
  /\bpool(s|ed|ing)?\b/i,
  /\bqueu(e|es|ed|ing)\b/i,
  /\blaps(e|es|ed|ing)\b/i,
  /\bdisplac(e|es|ed|ing|ement)\b/i
];

/** The words of an id list's elements' text, in document order. */
function namedBy(el: Element, attr: string): string[] {
  const ids = (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '');
}

/**
 * Fails when the element's text or an accessible name in it (aria-label, the text aria-labelledby
 * and aria-describedby point to, title, alt) holds "pool", "queue", "lapse" or "displaced" in any
 * form of the word, any case. "Line" is not checked (spec §sec-tests).
 */
export function expectNoMoneyJargon(el: Element): void {
  const texts: string[] = [el.textContent ?? ''];
  for (const e of [el, ...el.querySelectorAll('*')]) {
    for (const a of ['aria-label', 'title', 'alt']) {
      const v = e.getAttribute(a);
      if (v) texts.push(v);
    }
    texts.push(...namedBy(e, 'aria-labelledby'), ...namedBy(e, 'aria-describedby'));
  }
  for (const t of texts) {
    for (const re of JARGON) expect(t).not.toMatch(re);
  }
}
