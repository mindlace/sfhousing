import { expect } from 'vitest';

/** Any form of pool, queue, lapse or displace, by word start. */
const JARGON = /\b(pool|queu|laps|displac)\w*/i;

/** The words of an id list's elements' text, in document order. */
function namedBy(el: Element, attr: string): string[] {
  const ids = (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean);
  return ids.flatMap((id) => {
    const target = el.ownerDocument.getElementById(id);
    if (!target) return [];
    const out: string[] = [];
    const w = target.ownerDocument.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n.textContent ?? '');
    return out;
  });
}

/**
 * Fails when the element's text or an accessible name in it (aria-label, the text aria-labelledby
 * and aria-describedby point to, title, alt) holds "pool", "queue", "lapse" or "displace" in any
 * form of the word (by word start), any case, each text node and name on its own. "Line" is not checked (spec §sec-tests).
 */
export function expectNoMoneyJargon(el: Element): void {
  // Each text node alone: joined textContent would run "Federal pool" into the next element.
  const texts: string[] = [];
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n.textContent ?? '');
  for (const e of [el, ...el.querySelectorAll('*')]) {
    for (const a of ['aria-label', 'title', 'alt']) {
      const v = e.getAttribute(a);
      if (v) texts.push(v);
    }
    texts.push(...namedBy(e, 'aria-labelledby'), ...namedBy(e, 'aria-describedby'));
  }
  for (const t of texts) {
    expect(t).not.toMatch(JARGON);
  }
}
