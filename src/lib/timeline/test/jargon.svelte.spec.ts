import { afterEach, describe, expect, it } from 'vitest';
import { expectNoMoneyJargon } from './jargon';

function box(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('expectNoMoneyJargon', () => {
  it('passes clean text and names', () => {
    const el = box('<p>Federal tax credits</p><button aria-label="Open">Open</button>');
    expect(() => expectNoMoneyJargon(el)).not.toThrow();
  });

  it('fails a word that runs into the next element in joined text (control)', () => {
    const el = box('<span>Federal pool</span><span>City: bonds</span>');
    expect(el.textContent).toContain('poolCity');
    expect(() => expectNoMoneyJargon(el)).toThrow();
  });

  it('fails other forms: queueing, displacements, laps, pooled', () => {
    for (const w of ['queueing', 'displacements', 'lapsed', 'Pools', 'queued']) {
      expect(() => expectNoMoneyJargon(box(`<p>${w}</p>`)), w).toThrow();
    }
  });

  it('fails an accessible name', () => {
    const el = box('<i aria-label="the pool"></i><b id="n">queued</b><u aria-labelledby="n"></u>');
    expect(() => expectNoMoneyJargon(el)).toThrow();
  });
});
