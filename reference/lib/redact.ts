import type { Claim } from './claim';

export const CONTACT_RULE = 'contact/v1';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const PHONE = /(?<![\d-])(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\d-])/g;

/** Contact details in free text become [email] and [phone]; emails first. */
export function redactText(text: string): { text: string; email: number; phone: number } {
  let email = 0;
  let phone = 0;
  const out = text
    .replace(EMAIL, () => {
      email++;
      return '[email]';
    })
    .replace(PHONE, () => {
      phone++;
      return '[phone]';
    });
  return { text: out, email, phone };
}

/** Every string in every claim's `values`; returns new claims and what was replaced. */
export function redact(claims: Claim[]): { claims: Claim[]; counts: Record<string, number> } {
  const counts: Record<string, number> = { email: 0, phone: 0 };
  const out = claims.map((c) => {
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(c.values)) {
      const r = redactText(v);
      counts.email += r.email;
      counts.phone += r.phone;
      values[k] = r.text;
    }
    return { ...c, values };
  });
  return { claims: out, counts };
}
