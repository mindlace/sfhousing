/** What the names in the sizes' form say, in plain words. */
import type { Flag, JobSize, NoSize, SizeSource } from './form';

export const sourceText: Record<SizeSource, string> = {
  planning: "Planning's figure",
  'planning-share': "a share of Planning's figure, by the shapes",
  'planning-share-stated': "a share of Planning's figure, by the homes or stories stated",
  roll: 'the tax roll',
  shape: "the building's shape",
  footprint: 'footprint times stories',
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
  'footprint-set-aside': 'footprint times stories is too much for the volume or the homes',
  'lot-set-aside': 'the roll or the shape is not used: it is of something else on the lot',
  'lot-outside-band': 'by the roll or the shape, much or little housing a home',
  'cost-apart': "the permit's cost is far from what so much floor costs",
  'cost-too-low': "the permit's cost is too low for the only size there is, so no floor is added",
  'told-as-moved': 'the floor said to be added is the floor that is moved, and counted there',
  'use-without-column': 'Planning has no column for one of its uses',
  'code-only-use': 'a use that only an occupancy code names has no floor',
  'energy-far': 'the energy reports are over three times the size, or under a third',
  'lot-shared': 'its part of what several share on the lot'
};

export const notCountedText: Record<NonNullable<JobSize['notCounted']>, string> = {
  'floor-of-a-building': 'its floor is counted with a building',
  'no-change': 'the floor keeps its use',
  'same-rooms': 'the rooms are let as before'
};
