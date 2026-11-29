/** The reveal's beats, in order: the timeline and the dialog carry the current one as
 *  `data-phase`. */
export const REVEAL_PHASES = ['box', 'deal', 'turn', 'accept', 'land', 'settled'] as const;
export type RevealPhase = (typeof REVEAL_PHASES)[number];
