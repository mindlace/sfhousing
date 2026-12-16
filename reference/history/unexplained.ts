/** The trace's faults and their kinds, shared by the trace and the imagery trace. */

/** One thing or item the trace cannot account for. `item` and `claim` are null when none applies. */
export interface Unexplained {
  thing: string;
  item: string | null;
  claim: string | null;
  why: string;
}

/** Each kind of fault and the words it is reported in; a kind is counted by its name here. */
export const WHY = {
  dayNotPicked: "the day is not the picked claim's",
  valueNotPicked: "the value is not a figure of the picked claim's",
  pickedNotInFrom: 'the picked claim is not in the from',
  pickedNotClaim: 'the picked claim is not a claim of the thing',
  fromUnknown: 'a from names an id that is neither a claim nor an item',
  neither: 'the claim is neither used nor listed unused',
  both: 'the claim is both used and listed unused',
  listedTwice: 'the claim is listed unused under two reasons',
  listedUnknown: 'a list of unused claims names an id that is not a claim of the thing',
  reasonUnknown: 'an unused reason is not in the closed list',
  noThingItem: 'the thing has no thing item',
  heardNotMember: "a heard of is no member's resolved day",
  cycle: 'the froms lead back to the item',
  speakerNotInFrom: "a claim that speaks to the event is not in the event's from",
  coverageUnfounded:
    'a claim listed before coverage is not an on-site claim of a thing that began before the inspections',
  listedButSpeaks: 'a claim listed as speaking to no event speaks to a row of the tables',
  figureWhenNotEvent: "the figure's day is not its event's",
  lineNoMemberFigure: 'a homes line has no member figure behind it',
  lineValueDiffers: "a homes line is not the sum of its members' figures",
  lineAbsent: 'a homes line is absent though members have the figures',
  siteEventMissing: 'a site names an event that no event item holds',
  siteEventDiffers: "a site's event differs from its event item",
  siteNotInFrom: "a site's thing or event is not in its from",
  siteOutOfOrder: "a site's things are not in the order of what happened on the lot",
  claimedDiffers: "the claimed list is not what the from's claims say, in the from's order",
  fallbackInFrom:
    "a claim of a fallback speaker is in the event's from though a speaker ranked before it gives a day",
  standInHow:
    'an event picked from a fallback speaker does not say it stands in, or one that says so was not',
  fallbackUnfounded:
    "a claim listed as a fallback not needed is no fallback speaker's claim standing aside",
  newStructureDiffers:
    "a thing's newStructure, what decided it or its chance is not its hand reading or its " +
    'answer at the bar, or is given with neither',
  oneBuildingDiffers: "a project's oneBuilding is not its members' new structures by lot and homes",
  imageryEndNotReading: "an end of an image range is not a reading's day",
  imageryEndsOutOfOrder: 'the earlier image is not before the later',
  imageryReadingUnplaced:
    'a reading or document is in no site item, or a reading, document or check in two',
  imageryEventUnlisted: 'an image event is not in its site item',
  imageryByDisagrees: 'the later image does not show what the event says',
  imageryStopFlagDiffers:
    "a stop's noWorkSeenBefore is not whether its buildings' images show work or a structure " +
    'by its later image'
} as const;
export type UnexplainedKind = keyof typeof WHY;

const KIND_OF_WHY = new Map<string, UnexplainedKind>(
  (Object.keys(WHY) as UnexplainedKind[]).map((k) => [WHY[k], k])
);
/** The kind of fault a report line is, by its words. */
export function unexplainedKind(why: string): UnexplainedKind {
  const kind = KIND_OF_WHY.get(why);
  if (!kind) throw new Error(`not a reason the trace gives: ${why}`);
  return kind;
}
