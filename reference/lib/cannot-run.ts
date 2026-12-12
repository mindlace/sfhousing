/** The record could not run: a missing input, an unreadable file or a bad catalogue (exit 2). */
export class CannotRun extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CannotRun';
  }
}
