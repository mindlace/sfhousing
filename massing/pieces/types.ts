import type { SideRef } from '../layout/types';

export type PieceKind = 'bay' | 'notch' | 'light-well' | 'face-step' | 'roof-box';

/** One small piece set on a layout's volume, placed against a side. */
export interface PiecePlacement {
  kind: PieceKind;
  side: SideRef;
  /** Middle along the side, and how far in from it the wall line stands (0 for roof boxes: see inM). */
  alongM: number;
  inM: number;
  widthM: number;
  depthM: number;
  /** Stories it spans: a bay from the second story up has fromStory 1. */
  fromStory: number;
  toStory: number;
  /** 0 a square box; up to 0.5, the share of the width its sides lean in (builder's call: 0 this round). */
  splay: number;
}
