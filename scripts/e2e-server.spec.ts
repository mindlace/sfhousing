import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { claimPort, wantedPort } from './e2e-server';

describe('the e2e server port', () => {
  it('is any free port by default, and a taken one is refused', async () => {
    const holder = createServer();
    await new Promise<void>((done) => holder.listen(0, done));
    const taken = (holder.address() as AddressInfo).port;
    try {
      const free = await claimPort(wantedPort(undefined));
      expect(free).toBeGreaterThan(0);
      expect(free).not.toBe(taken);
      await expect(claimPort(taken)).rejects.toThrow('EADDRINUSE');
    } finally {
      await new Promise((done) => holder.close(done));
    }
  });

  it('is the one SFH_E2E_PORT names, which must be a port', () => {
    expect(wantedPort('4206')).toBe(4206);
    expect(wantedPort('')).toBe(0);
    for (const bad of ['x', '0', '70000', '42.5'])
      expect(() => wantedPort(bad)).toThrow('SFH_E2E_PORT');
  });
});
