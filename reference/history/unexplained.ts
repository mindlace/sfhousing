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
    'by its later image',
  spaceNoAnswer: 'a judgment or a use has no answer and no reading behind it',
  spaceJudgmentDiffers:
    "a judgment, its chance or what decided it is not the reader's or the answer at the bar",
  spaceUseRefused: 'a use is given that the bar refuses',
  spaceUseAbsent: 'a use that passes the bar, or that the reader gives, is not given',
  spaceNotAdmitted:
    'a space alteration is not judged to change floor area or use, or was a thing of another kind',
  spaceNoItem: 'a permit judged to change floor area or use has no space alteration',
  spaceThingChanged:
    'a thing held before is not what it was, but for its uses, judgments, sizes and the claims they use',
  spaceEventDiffers:
    "an office event's claims, day, support, measures or from are not those of the City's entries",
  spaceStateDiffers:
    "a space alteration's state, how it ended or its lots are not what its events, claims and " +
    'links give',
  spaceUnsureDiffers:
    'the new permits left out as unsure, or their chances, are not what the answers give',
  spaceNoRow: 'a figure of floor area or office space follows no row of its table',
  spaceNotInWords: 'a size is not the number of square feet that the words it names say',
  spaceNotStated: 'a size, its side or its use is not what the claim or the answer gives',
  spaceParkingUnderUse: 'a parking size stands under a use',
  spaceFigureDiffers:
    'the value, support, measures or from of a figure of floor area is not what its claimed list gives',
  spaceDayDiffers:
    "the day of a figure of floor area is not its event's, nor what its source states without one",
  spaceTimesDiffer:
    'a size stands in more or fewer figures than the claims and the words state it, or in one ' +
    'with other sources or answers, or in another order',
  projectAreaDiffers:
    "a project's floorAreaCase, coversBuildings or officeAllocated is not what its members give",
  spaceStoriesDiffer:
    "the stories a permit adds are not what its form's rows give, or are given of one not let in",
  spaceJobsDiffer:
    "a project's jobs are not its members that change floor area or use, gathered by the links " +
    'that say they are the same work, each counted by the permit that changes the most',
  heardNotCounted:
    "a project's heard of or state is read from a space alteration or an office event"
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
