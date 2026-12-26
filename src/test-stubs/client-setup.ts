import { beforeAll } from 'vitest';
import { cdp, server } from 'vitest/browser';

// Every browser spec file runs in the same page, and an emulated theme or motion setting outlives
// the file that set it. Each file starts from the light theme and reduced motion, whatever ran
// before it and whatever the machine's own theme is.
beforeAll(async () => {
  if (server.browser !== 'chromium') return;
  await cdp().send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: 'light' },
      { name: 'prefers-reduced-motion', value: 'reduce' }
    ]
  });
});
