/**
 * The kinds of thing the history resolves. A space alteration adds or removes floor area, changes
 * a use or makes homes from a garage, and does not change the count of homes; `historyKindOf`
 * never gives it: the answers on floor area and use lay it over (`space-items.ts`).
 */
export const HISTORY_KINDS = [
  'planning-case',
  'building',
  'alteration',
  'demolition',
  'space-alteration',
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
  'office-approved',
  'office-revoked',
  'office-moved-to-large',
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

/**
 * What the City's list of the yearly office limit says of a case: office space approved, taken
 * back, or moved from the small projects' limit to the large ones'.
 */
export const OFFICE_EVENTS: readonly HistoryEvent[] = [
  'office-approved',
  'office-revoked',
  'office-moved-to-large'
];

const PERMIT_EVENTS: readonly HistoryEvent[] = [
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
];

/** The events each kind can have, in the order the report lists them; unresolved has none. */
export const EVENTS_OF: Record<HistoryKind, readonly HistoryEvent[]> = {
  'planning-case': [
    'application-filed',
    'entitlement-approved',
    'withdrawn',
    'disapproved',
    'closed',
    'reported',
    ...OFFICE_EVENTS
  ],
  building: PERMIT_EVENTS,
  alteration: PERMIT_EVENTS,
  demolition: [
    'permit-filed',
    'permit-issued',
    'work-began',
    'permit-completed',
    'ended',
    'reported'
  ],
  'space-alteration': PERMIT_EVENTS,
  unresolved: []
};

/** The five permit desk sources. */
export const PERMIT_DESK_SOURCES: readonly string[] = [
  'datasf-permits-newcon',
  'datasf-permits-named',
  'datasf-permits-cited',
  'datasf-permits-demolition',
  'datasf-permits-unit-change'
];
