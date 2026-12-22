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

function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(storageKey('store'), VERSION);
  request.onupgradeneeded = () => {
    for (const name of TABLES) request.result.createObjectStore(name, { keyPath: 'id' });
  };
  return settled(request);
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
  async delete(id: string): Promise<void> {
    await this.use('readwrite', (table) => table.delete(id));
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
