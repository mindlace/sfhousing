import { describe, expect, it } from 'vitest';
import type { Claim } from './claim';
import { CONTACT_RULE, redact, redactText } from './redact';

const claim = (values: Record<string, string>): Claim => ({
  id: 's#K:filed',
  origin: 'source',
  about: { type: 'permit', id: 'P1' },
  event: 'filed',
  when: null,
  rawWhen: 'jo.doe@sfgov.org',
  implausible: null,
  figures: {},
  values,
  link: null,
  row: { source: 's', key: 'K', n: 0 },
  field: null,
  measure: 'permit-desk'
});

describe('the contact rule', () => {
  it('is named', () => {
    expect(CONTACT_RULE).toBe('contact/v1');
  });

  it('replaces an address and a number and counts them', () => {
    expect(redactText('Call 415-555-0100 or (628) 652-7600, or write jo.doe@sfgov.org.')).toEqual({
      text: 'Call [phone] or [phone], or write [email].',
      email: 1,
      phone: 2
    });
  });

  it('leaves permit numbers, case ids, lots, days, money and postcodes alone', () => {
    const t = '201910073782 2015-000453PRJ 3702-803 2019-10-07 $1,250,000 94103-1234 9005216S';
    expect(redactText(t)).toEqual({ text: t, email: 0, phone: 0 });
  });

  it('touches values only and returns new claims', () => {
    const c = claim({ contact: 'a@b.org', note: 'call 415-555-0100 now', plain: 'none' });
    const r = redact([c]);
    expect(r.claims[0].values).toEqual({
      contact: '[email]',
      note: 'call [phone] now',
      plain: 'none'
    });
    expect(r.claims[0]).not.toBe(c);
    expect(c.values.contact).toBe('a@b.org');
    expect(r.claims[0].rawWhen).toBe('jo.doe@sfgov.org');
    expect(r.claims[0].id).toBe(c.id);
    expect(r.counts).toEqual({ email: 1, phone: 1 });
  });
});
