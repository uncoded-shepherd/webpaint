import { NotBuiltError } from '@app/engine';

export function notBuilt(what: string): Promise<never> {
  return Promise.reject(new NotBuiltError(what));
}
