import { describe, expect, it } from 'vitest';
import { fixedRef, isFixedRef, isOutlookRef, marketRef, OUTLOOK_ID, outlookRef } from './rows';

describe('the outlook ref', () => {
  it('is a fixed ref and an outlook ref', () => {
    expect(isFixedRef(outlookRef())).toBe(true);
    expect(isOutlookRef(outlookRef())).toBe(true);
    expect(outlookRef()).toEqual({ kind: 'money', id: OUTLOOK_ID, span: -1 });
  });

  it('is not the market or a kind row, and a policy named like it is not fixed', () => {
    expect(isOutlookRef(marketRef())).toBe(false);
    expect(isOutlookRef(fixedRef('zoning'))).toBe(false);
    expect(isOutlookRef(null)).toBe(false);
    expect(isFixedRef({ kind: 'money', id: OUTLOOK_ID, span: 0 })).toBe(false);
    expect(isOutlookRef({ kind: 'money', id: OUTLOOK_ID, span: 0 })).toBe(false);
  });
});
