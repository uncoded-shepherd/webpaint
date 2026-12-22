import { storageKey } from '../brand.ts';

/** The size a new picture starts with. */
export const NEW_CANVAS = { width: 1280, height: 800 } as const;

export interface NewPicture {
  readonly width: number;
  readonly height: number;
  /** See-through, and not white. */
  readonly isClear: boolean;
}

const KEY = storageKey('clear-background');

/** What was chosen for the last new picture. */
export function startsClear(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'yes';
  } catch {
    return false;
  }
}

/** Only a yes is written down. A no is the way it was before anyone chose. */
export function rememberClear(isClear: boolean): void {
  try {
    if (isClear) window.localStorage.setItem(KEY, 'yes');
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private windows and full disks refuse. This picture is made all the same.
  }
}
