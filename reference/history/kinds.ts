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
    'reported'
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
