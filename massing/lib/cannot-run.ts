/** The judge could not run: a missing input or an unreadable file (exit 2). */
export class CannotRun extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CannotRun';
  }
}
