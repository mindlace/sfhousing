/** The kinds of thing the history resolves. */
export const HISTORY_KINDS = [
  'planning-case',
  'building',
  'alteration',
  'demolition',
  'unresolved'
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

/** The history's events: a resolved item names one in its `values.event`. */
export const HISTORY_EVENTS = [
  'application-filed',
  'entitlement-approved',
  'withdrawn',
  'disapproved',
  'cancelled',
  'closed',
  'permit-filed',
  'permit-issued',
  'authorised',
  'work-began',
  'certificate',
  'first-certificate',
  'final-certificate',
  'permit-completed',
  'ended',
  'reported'
] as const;
export type HistoryEvent = (typeof HISTORY_EVENTS)[number];
