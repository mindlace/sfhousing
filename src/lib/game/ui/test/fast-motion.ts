// Test support: the motion module with every length (`*_MS`) a fifth of itself, so that a spec that
// plays an animation through does not wait out its full length. Mock it in the spec:
//   vi.mock('$lib/game/ui/motion', async (orig) => fastMotion(await orig()));
type Motion = typeof import('../motion');

export const fastMotion = (motion: Motion): Motion =>
  Object.fromEntries(
    Object.entries(motion).map(([name, value]) => [
      name,
      name.endsWith('_MS') && typeof value === 'number' ? value / 5 : value
    ])
  ) as unknown as Motion;
