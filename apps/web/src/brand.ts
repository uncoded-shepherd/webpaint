/**
 * The product name, and the only place it is written. A rename is this one line:
 * the page title, the menus, the manifest, the file extension and the storage
 * keys all come from here.
 */
export const APP_NAME = 'webpaint';

/** Where the code is. A link in Help only: the app itself never asks this address for anything. */
export const SOURCE_CODE = 'https://github.com/uncoded-shepherd/webpaint';

/** The ending of a project, with the dot. */
export const DOCUMENT_EXTENSION = `.${APP_NAME}`;
export const DOCUMENT_MIME_TYPE = `application/x-${APP_NAME}+zip`;

/** Prefix for localStorage and IndexedDB names. */
export const storageKey = (name: string): string => `${APP_NAME}:${name}`;
