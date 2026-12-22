/** Thrown by a contract whose body a later milestone writes. */
export class NotBuiltError extends Error {
  constructor(what: string) {
    super(`${what} is not built yet`);
    this.name = 'NotBuiltError';
  }
}

export function notBuilt(what: string): never {
  throw new NotBuiltError(what);
}
