// The rule for a round setting's id, shared by the policy document and the calibration. No imports.

const ROUND_SETTING_ID_RE = /^[a-z0-9-]{1,40}$/;

/** True for 1 to 40 characters, each a lower-case letter, a digit or a hyphen. */
export function isRoundSettingId(v: unknown): v is string {
  return typeof v === 'string' && ROUND_SETTING_ID_RE.test(v);
}
