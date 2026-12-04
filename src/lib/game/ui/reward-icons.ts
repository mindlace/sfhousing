// The reward cards' icons: stroked paths on a 48 by 48 view box, drawn at stroke 2.5 with round
// caps and joins, one path per stroke so each can draw in turn (`pathLength="1"`). Metro,
// fast-permits and city-money are the prototype's; the rest follow their style.
import type { RewardIcon } from '../catalogue/rounds';

export const REWARD_ICON_PATHS: Record<RewardIcon, readonly string[]> = {
  // A train's front on two tracks.
  rail: [
    'M15 5h18a4 4 0 0 1 4 4v21a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4z',
    'M15 11h18v8H15z',
    'M16 26h3M29 26h3',
    'M17 34l-6 10M31 34l6 10',
    'M13 40h22'
  ],
  // A tower and a train.
  metro: [
    'M4 42h40',
    'M8 42V12h12v30',
    'M12 18h4M12 24h4M12 30h4M12 36h4',
    'M24 20h20',
    'M30 26l4-6 4 6',
    'M26 26h16v12H26z',
    'M29 31h10',
    'M30 38l-2 4M38 38l2 4'
  ],
  // A bus's front.
  bus: [
    'M12 5h24a4 4 0 0 1 4 4v28H8V9a4 4 0 0 1 4-4z',
    'M18 9h12',
    'M12 13h24v11H12z',
    'M13 30h4M31 30h4',
    'M12 37v6h6v-6M30 37v6h6v-6'
  ],
  // A stopwatch.
  'deadline-clock': [
    'M24 13a15 15 0 1 0 0 30a15 15 0 0 0 0-30z',
    'M20 5h8M24 5v8',
    'M36 15l3-3',
    'M24 20v8l5 3'
  ],
  // A clock with speed lines.
  'fast-permits': [
    'M28 10a14 14 0 1 0 0 28a14 14 0 0 0 0-28z',
    'M28 16v8l6 4',
    'M4 17h7M2 24h7M4 31h7'
  ],
  // A page with a tick.
  'no-hearing': ['M12 4h18l8 8v32H12z', 'M30 4v8h8', 'M18 28l5 5 9-11'],
  // A certificate with a roof.
  bond: ['M8 18L24 6l16 12', 'M12 18h24v24H12z', 'M17 25h14M17 31h14', 'M17 37h6'],
  // A house and a coin.
  'city-money': [
    'M5 23l13-11 13 11',
    'M9 20v17h13',
    'M35 24a9 9 0 1 0 0 18a9 9 0 0 0 0-18z',
    'M35 28v10',
    'M38 30.5h-4.5a2 2 0 0 0 0 4h3a2 2 0 0 1 0 4H32'
  ],
  // A coin in a circling arrow.
  revolving: [
    'M40 24a16 16 0 1 1-4.7-11.3',
    'M37 5v8h-8',
    'M24 16a8 8 0 1 0 0 16a8 8 0 0 0 0-16z',
    'M24 20v8'
  ],
  // Two houses side by side: a region's.
  'regional-bond': [
    'M4 26l10-8 10 8',
    'M24 26l10-8 10 8',
    'M7 24v16h14V24',
    'M27 24v16h14V24',
    'M4 42h40'
  ],
  // A dome.
  federal: [
    'M24 6v8',
    'M12 28a12 12 0 0 1 24 0',
    'M10 28h28',
    'M14 28v12M21 28v12M27 28v12M34 28v12',
    'M6 42h36'
  ],
  // A columned bank.
  bank: ['M6 18L24 6l18 12H6z', 'M12 22v14M20 22v14M28 22v14M36 22v14', 'M8 40h32', 'M6 44h36'],
  // Two stacked coins.
  'state-money': [
    'M12 16a12 5 0 1 0 24 0a12 5 0 1 0-24 0',
    'M12 16v8a12 5 0 0 0 24 0v-8',
    'M12 24v8a12 5 0 0 0 24 0v-8'
  ],
  // Three fanned cards.
  'every-policy': [
    'M19 7h10a3 3 0 0 1 3 3v26a3 3 0 0 1-3 3H19a3 3 0 0 1-3-3V10a3 3 0 0 1 3-3z',
    'M16 12l-9 3 8 24 1-0.3',
    'M32 12l9 3-8 24-1-0.3'
  ]
};

/** The card back's gift, on a 16 by 16 view box (the goal's gift button draws the same). */
export const GIFT_PATH =
  'M2.5 6.5h11v2.5h-11zM3.5 9v5h9V9M8 6.5V14M8 6.5C6.5 6.5 4.5 5.5 5 4s2.5-.5 3 2.5c.5-3 2.5-4 3-2.5s-1.5 2.5-3 2.5';
