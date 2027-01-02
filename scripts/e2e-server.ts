// The server of the browser tests (playwright.config.ts): `wrangler dev` on a port of its own, so
// that runs in different worktrees never meet. The port is picked here, after the build, and not
// when Playwright starts: a minute lies between the two, in which another run could take it.
// SFH_E2E_PORT names a fixed port instead. Every argument goes to wrangler. It serves the folder of
// its run (scripts/e2e-workspace.ts), named by SFH_E2E_RUN.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openWorkspace } from './e2e-workspace';

/** Resolves to `port` if nothing listens on it, or to a free port for 0; rejects when it is taken. */
export function claimPort(port: number): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(port, () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === 'object' && address ? done(address.port) : fail(new Error('no port'))
      );
    });
  });
}

/** The port SFH_E2E_PORT asks for; 0, any free one, when it is unset or empty. */
export function wantedPort(value: string | undefined): number {
  if (!value) return 0;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error(`SFH_E2E_PORT must be a port number, got "${value}"`);
  return port;
}

/** The line playwright.config.ts reads the port from, printed once the server answers. */
export const readyLine = (port: number): string => `e2e server ready on port ${port}.`;

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

async function main(args: string[]): Promise<void> {
  const dir = await openWorkspace(process.env.SFH_E2E_RUN || String(process.pid));
  const port = await claimPort(wantedPort(process.env.SFH_E2E_PORT));
  const origin = `http://localhost:${port}`;
  const server = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--config',
      join(dir, 'wrangler.jsonc'),
      '--persist-to',
      join(dir, 'state'),
      '--port',
      String(port),
      '--var',
      `BETTER_AUTH_URL:${origin}`,
      ...args
    ],
    { stdio: 'inherit' }
  );
  server.once('error', (error) => {
    console.error(error);
    process.exit(1);
  });
  server.once('exit', (code) => process.exit(code ?? 1));
  // Playwright's own timeout ends this, and stops the whole process group.
  while (!(await answers(`${origin}/about`))) await new Promise((r) => setTimeout(r, 250));
  console.log(readyLine(port));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
