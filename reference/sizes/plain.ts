/** What the names in the sizes' form say, in plain words. */
import type { Flag, JobSize, NoSize, ProjectFlag, SizeSource } from './form';
import type { LookedAt, Why } from './looked';

export const sourceText: Record<SizeSource, string> = {
  planning: "Planning's figure",
  'planning-share': "a share of Planning's figure, by the shapes",
  'planning-share-stated':
    "a share of Planning's figure, by the homes or stories stated, or evenly",
  roll: 'the tax roll',
  shape: "the building's shape",
  'shape-share': 'a part of the shape on a lot of several',
  footprint: 'footprint times stories',
  'footprint-share': 'a part of the footprint on a lot of several, times stories',
  form: "what the permit's form says",
  'office-allocation': "the City's office approval",
  words: 'words of the record',
  'ground-floor': 'shops on the ground floor, by the footprint',
  'one-use': 'the total, all of one use',
  stories: 'added stories times the footprint',
  'roll-change': 'the change between two rolls',
  'whole-building': 'the whole building',
  'by-hand': 'read by hand'
};

export const noneText: Record<NoSize, string> = {
  'no-source': 'no source gives its floor',
  'not-shared': "Planning's figure is for several buildings, and nothing tells how to share it",
  'part-of-building-not-said': 'only a part of the building changes, and nothing says how much',
  'buildings-missing': "Planning's figure is for more buildings than the history has",
  'no-lot': 'it is on no lot of today'
};

export const flagText: Record<Flag, string> = {
  disagree: 'another source is far from the size, and the low or high reaches it',
  'planning-set-aside': "some of Planning's figure, or all of it, is not used",
  'planning-over-band': 'much housing a home, kept: Planning has the same homes',
  'planning-more-homes': "Planning's figure is for more homes than the buildings that share it",
  'planning-not-shared': "Planning's figure is for several buildings and could not be shared",
  'over-lot-shape': 'more floor than the shape of its whole lot shows, with what stood there',
  'footprint-set-aside': 'footprint times stories is too much for the volume or the homes',
  'lot-set-aside': 'the roll or the shape is not used: it is of something else on the lot',
  'lot-outside-band': 'by the roll or the shape, much or little housing a home',
  'cost-apart': "the permit's cost is far from what so much floor costs",
  'cost-too-low': "the permit's cost is too low for the only size there is, so no floor is added",
  'told-as-moved': 'the floor said to be added is the floor that is moved, and counted there',
  'use-without-column': 'a figure by use leaves out one of its uses',
  'code-only-use': 'a use that only an occupancy code names has no floor',
  'energy-far': 'the energy reports are over three times the size, or under a third',
  'lot-shared': 'its part of what several share on the lot'
};

export const lookedAtText: Record<LookedAt, string> = {
  planning: 'Planning',
  words: 'words',
  roll: 'the roll',
  shape: 'the shape',
  footprint: 'footprint times stories',
  'cleared-lots': 'what was cleared off its lots',
  stories: 'added stories times the footprint',
  'roll-change': 'the change between two rolls',
  'whole-building': 'the whole building'
};
export const whyText: Record<Why, string> = {
  used: 'used',
  after: 'it comes after another',
  'no-case': 'no case of its work',
  'no-floor-before': 'its case gives no floor before the work',
  'no-floor-after': 'its case gives no floor after the work',
  'no-floor-of-it': 'its case has no floor of its uses',
  'buildings-missing': 'its figure is for more homes than the buildings have, so one is missing',
  'not-shared': 'its figure is for several buildings, and nothing tells how to share it',
  'far-from-standing': 'far from what stands, by the roll and the shape together',
  'no-homes-column': 'it has no column for the homes',
  'no-hotel-column': 'it has no column for the hotel, and its housing may be that',
  'several-works': 'set aside: of several works, and nothing says which floor is whose',
  'floor-stays': 'set aside: of floor that stays',
  'over-its-lots': 'set aside: more than what stands on its lots could hold',
  'columns-set-aside': 'set aside: of more than the job, no floor, or not what the job does',
  'no-change-told': 'it tells of no floor added, taken away or put to another use',
  'none-stated': 'none state its floor',
  'uses-alone': 'read only for its uses, once it is finished',
  'leaves-use-out': 'not of all its uses',
  'outside-band': 'too much or too little housing for its homes',
  'cost-far': "the permit's cost is far from it, so it is of something else there",
  'not-its-own': 'what stands there is another building',
  'no-roll': 'not alone on its lots, or no roll shows it',
  'no-roll-before': 'no roll before the work lists floor',
  'newer-on-roll': 'it shows a building put up since',
  'not-finished': 'read only for a finished building',
  'no-shape': 'no shape there, or too low for its stories, or built since',
  'shape-instead': 'it goes by the shape where there is one',
  'no-footprint-stories': 'no footprint, or no stories are given',
  'volume-too-low': 'its volume is too low for so many stories',
  'lot-shared': 'another building stood on the lots too',
  'part-of-cleared': 'used: its part of what several took off them',
  'counted-with-building': 'the floor is counted with a building',
  'adds-no-floor': 'the work adds no floor',
  'may-add-floor': 'the work may add floor too, and nothing says how much',
  'no-stories': 'no stories are added',
  'newer-building': 'a building put up since is what the shape shows',
  'no-footprint': 'no footprint there',
  'job-not-finished': 'read only for a finished job with its days',
  'no-growth': 'no growth on the rolls, or other work there between them',
  'cost-too-low': "too much floor for the permit's cost",
  'told-as-moved': 'it is the floor that is moved, and counted there',
  'told-as-added': 'the floor is counted as added',
  'same-rooms': 'the rooms are let as before',
  'keeps-use': 'the floor keeps its use',
  'changes-no-use': 'the permit changes no use',
  'figure-gives-it': 'a figure gives the change',
  'part-alone': 'only a part of the building changes',
  'use-stays': 'a use of the building stays, or none is named before or after',
  'other-work-moves-it': 'another work of the job moves it',
  'other-use-there': 'the roll shows a use there that the job does not change',
  'same-change-twice': 'another job makes the same change there',
  'no-building-size': 'nothing gives the building'
};

export const projectFlagText: Record<ProjectFlag, string> = {
  'built-on-lot': 'a building stands or is built on a lot of it',
  'later-plan-on-lot': 'a later plan is for a lot of it'
};

export const notCountedText: Record<NonNullable<JobSize['notCounted']>, string> = {
  'floor-of-a-building': 'its floor is counted with a building',
  'no-change': 'the floor keeps its use',
  'same-rooms': 'the rooms are let as before'
};
