/**
 * The institution answered, but has nothing for the account: no balance, no
 * list, or no such account.
 *
 * It is an error like any other for an open account. During the final sync of an
 * account the user confirmed as closed it means there is nothing left to load
 * (see services/common/accountClosure.ts). Never throw it for a failed request.
 */
export class SourceNoDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceNoDataError';
  }
}
