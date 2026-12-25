// How `pipeline/cli.ts` ends. A write to a pipe may still be waiting when the command is done, and
// `process.exit` drops what waits: `… | tee log` lost the end of a long output.

/** Waits until `stream` has passed on all that was written to it, or its reader is gone. */
function written(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((done) => {
    // A reader that has gone (`… | head`) is no error of the command.
    stream.on('error', () => done());
    stream.write('', () => done());
  });
}

/**
 * Ends the process with the code `work` gives, or with 1 after printing the error it fails with,
 * once stdout and stderr are written out. A handle that the command left open does not hold it.
 */
export async function exitWhenWritten(work: Promise<number>): Promise<void> {
  let code = 1;
  try {
    code = await work;
  } catch (e) {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  }
  await Promise.all([written(process.stdout), written(process.stderr)]);
  process.exit(code);
}
