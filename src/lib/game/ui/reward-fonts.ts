// The reward card's two Barlow faces (self-hosted from @fontsource, imported by RewardCard). The
// box waits for them so a figure never changes width while it counts.

/** The card's faces as `document.fonts` names them: the title's and the figure's. */
export const REWARD_FACES = [
  '600 16px "Barlow Semi Condensed"',
  '700 16px "Barlow Condensed"'
] as const;

/** Loads both faces; resolves when each has loaded or failed, never rejects. */
export async function loadRewardFonts(): Promise<void> {
  await Promise.allSettled(REWARD_FACES.map((face) => document.fonts.load(face)));
}
