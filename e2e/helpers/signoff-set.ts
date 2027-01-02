/**
 * The browser tests signoff runs before a merge (`npm run test:e2e:signoff`): what would make a
 * staging build useless, and what only a real server, worker or map can show. A release runs all
 * of e2e/. Each file with the start of its tests' titles, or `all`; scripts/e2e-sets.spec.ts fails
 * when a title is no longer there. Keep a screen's whole set under about 200 seconds of test time.
 */
export type SignoffSet = Record<string, 'all' | readonly string[]>;

export const DESKTOP_SET: SignoffSet = {
  'auth-methods-default': 'all',
  'auth-session': 'all',
  brush: ['paint: a drag paints 6 stories', 'stamps: a click and a keyboard Enter'],
  'cache-headers': 'all',
  'data-route': 'all',
  'dataset-forms': ['a plan and a policy published on a dataset'],
  'game-journey': 'all',
  'game-save': 'all',
  headers: 'all',
  history: [
    "opens paused at the record's date",
    'plays and the headline moves',
    'presses the stalled lot and opens its panel'
  ],
  map: [
    'E1: / loads the map',
    'the map stands on the fixture’s hill',
    'the fixture’s overpass is a deck',
    'context lost: overlay with Reload',
    'E5: lot state persists',
    'every box of the 8-part parcel 3512014'
  ],
  'password-auth': 'all',
  'scenario-data': 'all',
  sim: [
    'a transit rule resolves its lots and refills the forecast',
    'clicking a lot selects the transit rule',
    'a project card names the rule that allowed its lot'
  ],
  'sim-share': [
    'publish round trip',
    'autosave survives a reload',
    'a stored schema-2 policy opens with the upgraded notice'
  ]
};

/** What a phone's screen and touch change: the targets' sizes, and the journey by pointer. */
export const PHONE_SET: SignoffSet = {
  'game-journey': [
    'a new visitor paints, starts, wins current law',
    'in round 1 the rail rule switched on wins'
  ],
  targets: 'all'
};

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Playwright's `grep` for a set. It is held to the project, the file, the describes and the title,
 * with a space between each.
 */
export const grepOf = (set: SignoffSet): RegExp =>
  new RegExp(
    Object.entries(set)
      .map(([file, titles]) => {
        const start = `(?:^|[ /])${literal(file)}\\.spec\\.ts `;
        return titles === 'all' ? start : `${start}(?:.* )?(?:${titles.map(literal).join('|')})`;
      })
      .join('|')
  );
