/** The session is missing or was rejected; nothing else will work either. */
export class QuestradeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuestradeAuthError';
  }
}
