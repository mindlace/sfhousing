import { describe, expect, it } from 'vitest';
import { BuildError } from '../../lib/build-error';
import {
  ROUND_ID_RE,
  heldList,
  parseRoundsFile,
  roundIdOf,
  type RoundsFile
} from '../../enrichment/rounds-schema';
import { miniRoundsFile } from '../fixtures/affordable-mini';

function refusal(edit: (f: RoundsFile) => void, path: RegExp, word: RegExp): void {
  const f = structuredClone(miniRoundsFile());
  edit(f);
  let error: unknown;
  try {
    parseRoundsFile(f, 'mini');
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(BuildError);
  const message = (error as BuildError).message;
  expect(message).toMatch(path);
  expect(message).toMatch(word);
}

const fed = (f: RoundsFile) => f.programmes[0];
const rounds = (f: RoundsFile) => fed(f).rounds;

describe('round ids', () => {
  it('builds and matches the id', () => {
    expect(roundIdOf('state-ahsc', 2023, 1)).toBe('state-ahsc-2023-r1');
    expect(ROUND_ID_RE.exec('state-prop-1-2026-2026-r3')?.slice(1)).toEqual([
      'state-prop-1-2026',
      '2026',
      '3'
    ]);
    expect(ROUND_ID_RE.test('state-ahsc-2023-r0')).toBe(false);
  });

  it('says a list is held when statewide is set', () => {
    const r = miniRoundsFile().programmes[0].rounds[0];
    expect(heldList(r)).toBe(true);
    expect(heldList({ ...r, statewide: null })).toBe(false);
  });
});

describe('parseRoundsFile', () => {
  it('accepts the mini rounds file', () => {
    expect(parseRoundsFile(miniRoundsFile(), 'mini')).toEqual(miniRoundsFile());
  });

  it('refuses a round id that does not match its programme, year and number', () => {
    refusal(
      (f) => {
        rounds(f)[0].id = 'state-ahsc-2022-r2';
      },
      /mini: \$\.programmes\[0\]\.rounds\[0\]\.id/,
      /match/
    );
    refusal(
      (f) => {
        rounds(f)[0].id = 'federal-tax-credits-2021-r2';
      },
      /rounds\[0\]\.id/,
      /match/
    );
  });

  it('refuses a round numbered 0', () => {
    refusal(
      (f) => {
        rounds(f)[0].id = 'federal-tax-credits-2022-r0';
      },
      /rounds\[0\]\.id/,
      /match/
    );
  });

  it('refuses an application number used twice in one round', () => {
    refusal(
      (f) => {
        rounds(f)[0].sanFrancisco.push({ ...rounds(f)[0].sanFrancisco[0] });
      },
      /rounds\[0\]\.sanFrancisco\[1\]\.application/,
      /twice/
    );
  });

  it('refuses caps not ascending by day', () => {
    refusal(
      (f) => {
        fed(f).caps.push({ ...fed(f).caps[0], from: 17000 });
      },
      /programmes\[0\]\.caps\[1\]\.from/,
      /ascending/
    );
  });

  it('refuses a riding programme with rounds of its own', () => {
    refusal(
      (f) => {
        f.programmes[3].rounds = structuredClone(rounds(f));
      },
      /programmes\[3\]\.rounds/,
      /rider/
    );
  });

  it('refuses a programme riding on one that rides', () => {
    refusal(
      (f) => {
        f.programmes[4].rides = { on: 'state-tax-credits', how: 'with' };
      },
      /programmes\[4\]\.rides\.on/,
      /rides/
    );
  });

  it('refuses a rider whose rulesFrom is not a round of the programme it rides on', () => {
    refusal(
      (f) => {
        f.programmes[3].rulesFrom = 'state-ahsc-2023-r1';
      },
      /programmes\[3\]\.rulesFrom/,
      /round/
    );
  });

  it('refuses a holder whose rulesFrom is not one of its rounds', () => {
    refusal(
      (f) => {
        fed(f).rulesFrom = 'state-ahsc-2023-r1';
      },
      /programmes\[0\]\.rulesFrom/,
      /round/
    );
  });

  it('refuses applications due after the award day', () => {
    refusal(
      (f) => {
        rounds(f)[0].applicationsDue = rounds(f)[0].awarded + 1;
      },
      /rounds\[0\]\.applicationsDue/,
      /award/
    );
  });

  it('refuses rounds out of order by award day', () => {
    refusal(
      (f) => {
        rounds(f)[1].awarded = rounds(f)[0].awarded - 10;
        rounds(f)[1].applicationsDue = null;
      },
      /rounds\[1\]\.awarded/,
      /ascending/
    );
  });

  it('refuses a held round with an undecided row', () => {
    refusal(
      (f) => {
        rounds(f)[0].sanFrancisco[0].awarded = null;
      },
      /rounds\[0\]\.sanFrancisco\[0\]\.awarded/,
      /undecided/
    );
  });

  it('refuses a round with statewide null and a decided row', () => {
    refusal(
      (f) => {
        rounds(f)[0].statewide = null;
      },
      /rounds\[0\]\.sanFrancisco\[0\]\.awarded/,
      /undecided/
    );
  });

  it('accepts a held round with no San Francisco row, keeping its statewide counts', () => {
    const f = miniRoundsFile();
    rounds(f)[0].sanFrancisco = [];
    expect(parseRoundsFile(f, 'mini')).toEqual(f);
  });

  it('accepts a round whose list is not held', () => {
    const f = miniRoundsFile();
    rounds(f)[1].statewide = null;
    rounds(f)[1].sanFrancisco[0].awarded = null;
    expect(parseRoundsFile(f, 'mini')).toEqual(f);
  });

  it('refuses statewide awards above applications', () => {
    refusal(
      (f) => {
        rounds(f)[0].statewide = { applications: 3, awards: 4 };
      },
      /rounds\[0\]\.statewide\.awards/,
      /applications/
    );
  });

  it('refuses a programme whose id is not its pool', () => {
    refusal(
      (f) => {
        fed(f).pool = 'other';
      },
      /programmes\[0\]\.pool/,
      /id/
    );
  });

  it('refuses a City call whose smallest site is above its largest', () => {
    refusal(
      (f) => {
        f.cityCalls[0].minHomes = 200;
      },
      /cityCalls\[0\]\.minHomes/,
      /largest/
    );
  });

  it('refuses settings without today-holds or crunch-2021, or with an id twice', () => {
    refusal(
      (f) => {
        f.settings.pop();
      },
      /settings/,
      /crunch-2021/
    );
    refusal(
      (f) => {
        f.settings.push({ ...f.settings[0] });
      },
      /settings\[2\]\.id/,
      /twice/
    );
    refusal(
      (f) => {
        f.settings[0].id = 'Bad Id';
      },
      /settings\[0\]\.id/,
      /id/
    );
  });

  it('refuses a programme id, a round id and a City call id used twice', () => {
    refusal(
      (f) => {
        f.programmes[1].id = f.programmes[0].id;
      },
      /programmes\[1\]\.id/,
      /federal-tax-credits appears twice/
    );
    refusal(
      (f) => {
        rounds(f)[1].id = rounds(f)[0].id;
      },
      /programmes\[0\]\.rounds\[1\]\.id/,
      /federal-tax-credits-2022-r2 appears twice/
    );
    refusal(
      (f) => {
        f.cityCalls.push({ ...f.cityCalls[0] });
      },
      /cityCalls\[1\]\.id/,
      /city-call-2023 appears twice/
    );
  });

  it('refuses an unknown field and a fractional day', () => {
    refusal(
      (f) => {
        (f as unknown as Record<string, unknown>).extra = 1;
      },
      /mini: \$/,
      /Unrecognized/
    );
    refusal(
      (f) => {
        rounds(f)[0].awarded = 19050.5;
      },
      /rounds\[0\]\.awarded/,
      /int/
    );
  });
});
