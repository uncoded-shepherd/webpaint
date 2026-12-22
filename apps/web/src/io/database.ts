import { storageKey } from '../brand.ts';

// The one IndexedDB database. It holds unfinished work and signatures, for this
// browser only.

const VERSION = 1;
export type TableName = 'signatures' | 'recovery';
const TABLES: readonly TableName[] = ['signatures', 'recovery'];

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('The database refused.'));
    };
  });

function openAt(version: number | undefined): Promise<IDBDatabase> {
  const request = indexedDB.open(storageKey('store'), version);
  request.onupgradeneeded = () => {
    for (const name of TABLES) request.result.createObjectStore(name, { keyPath: 'id' });
  };
  return settled(request);
}

async function openDatabase(): Promise<IDBDatabase> {
  try {
    return await openAt(VERSION);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'VersionError') throw error;
    // A newer build of the app was here, and this older one was put back. Use
    // the database as that build left it: a table of ours that is gone fails on
    // its own, the others still work.
    return openAt(undefined);
  }
}

/** Records with an `id`, kept between visits. Every method may fail: private windows, a full disk. */
export class Table<T extends { readonly id: string }> {
  constructor(private readonly name: TableName) {}

  all(): Promise<T[]> {
    return this.use('readonly', (table) => table.getAll() as IDBRequest<T[]>);
  }
  async put(record: T): Promise<void> {
    await this.use('readwrite', (table) => table.put(record));
  }
  /** By key and not by `id`: a record that is not what it should be still has to go. */
  async delete(key: IDBValidKey): Promise<void> {
    await this.use('readwrite', (table) => table.delete(key));
  }
  async clear(): Promise<void> {
    await this.use('readwrite', (table) => table.clear());
  }

  // Opened for each use: a connection held open would block another tab that has
  // a newer version of the app.
  private async use<R>(
    mode: IDBTransactionMode,
    work: (table: IDBObjectStore) => IDBRequest<R>,
  ): Promise<R> {
    const database = await openDatabase();
    try {
      const transaction = database.transaction(this.name, mode);
      const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onabort = () => {
          reject(transaction.error ?? new Error('The database gave up.'));
        };
      });
      const [result] = await Promise.all([settled(work(transaction.objectStore(this.name))), done]);
      return result;
    } finally {
      database.close();
    }
  }
}
