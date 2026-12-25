// How `pipeline/cli.ts` ends. A write to a pipe may still be waiting when the command is done, and
// `process.exit` drops what waits: `… | tee log` lost the end of a long output.

/** A reader that has gone (`… | head`) is no error of the command; any other stops the process. */
function unlessClosed(e: NodeJS.ErrnoException): void {
  if (e.code !== 'EPIPE') throw e;
}

/** Waits until `stream` has passed on all that was written to it, or has failed to. */
const written = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise((done) => {
    stream.write('', () => done());
  });

/**
 * Ends the process with the code `work` gives, or with 1 after printing the error it fails with,
 * once stdout and stderr are written out. The work goes on when their reader leaves before that. A
 * handle that the command left open does not hold the process.
 */
export async function exitWhenWritten(work: Promise<number>): Promise<void> {
  const outputs = [process.stdout, process.stderr];
  for (const stream of outputs) stream.on('error', unlessClosed);
  let code = 1;
  try {
    code = await work;
  } catch (e) {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  }
  await Promise.all(outputs.map(written));
  process.exit(code);
}
