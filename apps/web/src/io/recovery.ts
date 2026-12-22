import type { PdfSource } from '@app/codecs';
import { storageKey } from '../brand.ts';
import type { Dialogs } from '../chrome/dialogs.ts';
import type { EditorStore } from '../state/store.ts';
import { codecs } from './codecs.ts';
import { Table } from './database.ts';
import type { Files } from './files.ts';

/** Unfinished work, as the document file would hold it. */
interface Draft {
  /** One for each open page, or two tabs would overwrite each other's. */
  readonly id: string;
  readonly name: string;
  readonly savedAt: number;
  readonly document: Uint8Array;
  readonly pdf: PdfSource | null;
}

const EVERY = 4000;
/** How long other open pages get to say which drafts are theirs. */
const ROLL_CALL = 400;
/** A copy nobody came back for goes: the next person at this browser should not find it. */
export const KEPT_FOR_DAYS = 7;
const KEPT_FOR = KEPT_FOR_DAYS * 24 * 60 * 60 * 1000;
const LONGEST_NAME = 200;

/** Said before a file is read that could end the page. */
export const NOT_KEPT =
  'This browser could not keep a copy of them, so a file that is too much for it can take them along.';
export const goOnWithoutCopy = (dialogs: Dialogs): Promise<boolean> =>
  dialogs.confirm({
    title: 'Go on without a copy?',
    text: `This picture has changes that were not saved. ${NOT_KEPT}`,
    yes: 'Go on',
    no: 'Cancel',
    danger: 'yes',
  });

export interface RecoveryOptions {
  readonly store: EditorStore;
  readonly dialogs: Dialogs;
  readonly files: Files;
  /** A stroke is being drawn: come back later. */
  isBusy(): boolean;
  /** Finish the stroke, as if the pointer had been released. */
  finishPress(): void;
}

/**
 * Keeps a copy of the work in this browser, and offers it back after a crash.
 * This is not saving. The copy outlives a save, because a download can be blocked
 * or cancelled without the page ever hearing of it; it goes when the page is
 * closed with nothing unsaved, or when another document takes its place.
 */
export class Recovery {
  private readonly table = new Table<Draft>('recovery');
  private readonly id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  private kept = -1;
  private writing: Promise<void> | null = null;
  /** The restored copy. It stays until there is a new one: it is the only one until then. */
  private restored: string | null = null;
  private hasOffered = false;
  private hasWarned = false;
  /** This document has been changed at some point, saved since or not. */
  private hasWork = false;
  /** Grows with every new document, so that a slow write of the old one is not kept. */
  private generation = 0;

  constructor(private readonly options: RecoveryOptions) {}

  start(): () => void {
    const { store } = this.options;
    let letGo: () => void = () => undefined;
    // Held for as long as this page lives, so that another tab does not take its
    // draft for the remains of a crash. The browser lets go of it for us.
    void locks()?.request(
      lockName(this.id),
      () => new Promise<void>((resolve) => (letGo = resolve)),
    );
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = ({ data }) => {
      if (data === WHO) channel.postMessage(this.id);
    };
    const timer = setInterval(() => void this.keep(), EVERY);
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') void this.keep();
    };
    const onLeave = (): void => {
      // Even with no copy yet: one that is being written can arrive after the page is gone.
      if (store.getState().isUnsaved || !this.hasWork) return;
      // Nothing started now is sure to finish, so the next visit gets a note that
      // can be written at once: this copy is not wanted back.
      noteLetGo([...lettingGo(), this.id, ...(this.restored ? [this.restored] : [])]);
      void this.forget();
    };
    const onReturn = (): void => {
      // The page was only put aside, and is alive again.
      const others = lettingGo().filter((id) => id !== this.id && id !== this.restored);
      noteLetGo(others);
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('pageshow', onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('pageshow', onReturn);
      letGo();
      channel.close();
    };
  }

  /** On a new visit: what did the last one leave behind? */
  async offer(): Promise<void> {
    const { store, dialogs, files } = this.options;
    if (this.hasOffered) return;
    this.hasOffered = true;
    let drafts: Draft[];
    try {
      drafts = await this.orphans();
    } catch {
      return;
    }
    for (const draft of drafts) {
      // Someone has begun to draw. Their work comes first; ask again next time.
      if (store.revision > 0) return;
      try {
        const answer = await dialogs.ask({
          title: 'Restore your last picture?',
          text: `"${draft.name}" was not saved when this page was closed on ${when(draft.savedAt)}. This browser keeps such a copy for ${KEPT_FOR_DAYS} days.`,
          yes: 'Restore',
          no: 'Discard',
          danger: 'no',
        });
        if (answer === null) return;
        if (answer) {
          try {
            const opened = await codecs.readDocument([draft.document]);
            files.show({ kind: 'document', document: opened }, draft.name, draft.pdf);
            store.noteChange(store.engine.canvas.bounds);
            this.restored = draft.id;
            await this.keep();
            return;
          } catch {
            dialogs.report('That picture could not be restored.');
          }
        }
        await this.table.delete(draft.id).catch(() => undefined);
      } catch {
        // One copy that cannot be shown must not hide the ones after it.
      }
    }
  }

  /**
   * Write a copy of what is on the canvas at this moment, even if an older one is being
   * written, and with the stroke that is being drawn. Before anything that could end the
   * page, such as a file from outside. False when there is unsaved work and no copy of it.
   */
  async keepNow(): Promise<boolean> {
    while (this.writing) await this.writing;
    this.options.finishPress();
    const { store } = this.options;
    const { revision } = store;
    if (!store.getState().isUnsaved) return true;
    await this.keep();
    return this.kept >= revision;
  }

  /** Write a copy, if there is anything new to keep. */
  async keep(): Promise<void> {
    if (this.writing) return;
    this.writing = this.write();
    try {
      await this.writing;
    } finally {
      this.writing = null;
    }
  }

  private async write(): Promise<void> {
    const { store, files } = this.options;
    const { revision, engine } = store;
    if (store.getState().isUnsaved) this.hasWork = true;
    if (!this.hasWork || revision === this.kept) return;
    if (this.options.isBusy()) return;
    const { generation } = this;
    try {
      const draft: Draft = {
        id: this.id,
        name: store.getState().documentName,
        savedAt: Date.now(),
        document: await codecs.writeDocument([
          {
            base: engine.canvas.clone(),
            rendered: engine.renderedCanvas(),
            ...engine.colours,
            palette: store.getState().palette,
            textObjects: engine.textObjects,
          },
        ]),
        pdf: files.source,
      };
      if (generation !== this.generation) return;
      await this.table.put(draft);
      if (generation !== this.generation) {
        // Another document came in while this one was being written.
        await this.table.delete(this.id).catch(() => undefined);
        return;
      }
      this.kept = revision;
      await this.forgetRestored();
    } catch {
      // No room, a private window, or a database this version cannot use. Saving
      // still works, and that is what the user has to hear, once.
      if (!this.hasWarned && generation === this.generation) {
        this.hasWarned = true;
        this.options.dialogs.report(
          'This browser cannot keep a copy of unsaved work.',
          'Save the picture as a file before you close this page.',
        );
      }
    }
  }

  /** Another document has taken the place of the one the copy was of. */
  letGo(): void {
    this.generation += 1;
    this.hasWork = false;
    void this.forget();
  }

  /** What closed pages left in this browser. The work of pages that are open stays. */
  async removeLeftBehind(): Promise<void> {
    const records: unknown[] = await this.table.all();
    const open = await openPages(records.map(keyOf));
    for (const record of records) {
      const key = keyOf(record);
      if (key !== this.id && !open.has(key)) await this.table.delete(key);
    }
    noteLetGo([]);
  }

  private async forgetRestored(): Promise<void> {
    const { restored } = this;
    this.restored = null;
    if (restored) await this.table.delete(restored).catch(() => undefined);
  }

  private async forget(): Promise<void> {
    this.kept = -1;
    void this.forgetRestored();
    await this.table.delete(this.id).catch(() => undefined);
  }

  /**
   * The copies no open page owns, newest first. Nothing in the table is trusted:
   * another version may have written it, or another page of this origin. What
   * cannot be read, is too old or was let go of is deleted here.
   */
  private async orphans(): Promise<Draft[]> {
    const records: unknown[] = await this.table.all();
    const unwanted = new Set(lettingGo());
    noteLetGo([]);
    if (records.length === 0) return [];
    const open = await openPages(records.map(keyOf));
    const oldest = Date.now() - KEPT_FOR;
    const drafts: Draft[] = [];
    for (const record of records) {
      const key = keyOf(record);
      if (key === this.id || open.has(key)) continue;
      const draft = asDraft(record);
      if (draft && draft.savedAt >= oldest && !unwanted.has(draft.id)) drafts.push(draft);
      else await this.table.delete(key).catch(() => undefined);
    }
    return drafts.sort((a, b) => b.savedAt - a.savedAt);
  }
}

const CHANNEL = storageKey('drafts');
const WHO = 'who is there?';
/** Not there on a page that came over plain HTTP. */
const locks = (): LockManager | undefined => (navigator as { locks?: LockManager }).locks;

/** The drafts whose pages are still open, out of the keys of all of them. */
async function openPages(keys: readonly IDBValidKey[]): Promise<Set<IDBValidKey>> {
  const ids = keys.filter((key) => typeof key === 'string');
  const manager = locks();
  if (manager) {
    const held = new Set((await manager.query()).held?.map(({ name }) => name));
    return new Set(ids.filter((id) => held.has(lockName(id))));
  }
  // Second best, as a page the browser has put to sleep does not answer.
  const open = new Set<IDBValidKey>();
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }) => {
    if (typeof data === 'string') open.add(data);
  };
  channel.postMessage(WHO);
  await new Promise((resolve) => setTimeout(resolve, ROLL_CALL));
  channel.close();
  return open;
}

const lockName = (id: string): string => storageKey(`draft:${id}`);
const when = (time: number): string =>
  new Date(time).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/** The key the database holds a record under, whatever else the record is. */
const keyOf = (record: unknown): IDBValidKey => (record as { readonly id: IDBValidKey }).id;

const isCount = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0;
const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** A record as a draft, rebuilt field by field, or `null` when it is not one. */
function asDraft(record: unknown): Draft | null {
  if (typeof record !== 'object' || record === null) return null;
  const { id, name, savedAt, document, pdf } = record as Readonly<Record<string, unknown>>;
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt) ||
    !(document instanceof Uint8Array)
  ) {
    return null;
  }
  // Without its PDF the picture is still the work that was lost.
  return { id, name: name.slice(0, LONGEST_NAME), savedAt, document, pdf: asPdfSource(pdf) };
}

function asPdfSource(value: unknown): PdfSource | null {
  if (typeof value !== 'object' || value === null) return null;
  const { data, pageIndex, pageCount, pageSize, renderScale } = value as Readonly<
    Record<string, unknown>
  >;
  if (typeof pageSize !== 'object' || pageSize === null) return null;
  const { width, height } = pageSize as Readonly<Record<string, unknown>>;
  if (
    !(data instanceof Uint8Array) ||
    !isCount(pageIndex) ||
    !isCount(pageCount) ||
    pageIndex >= pageCount ||
    !isSize(width) ||
    !isSize(height) ||
    !isSize(renderScale)
  ) {
    return null;
  }
  return { data, pageIndex, pageCount, pageSize: { width, height }, renderScale };
}

// The drafts of pages that were closed with their work saved. A page that is
// going away can write this at once; the database takes time it may not get.

const LET_GO = storageKey('drafts-let-go');
const MOST_LET_GO = 50;

function lettingGo(): string[] {
  try {
    const found: unknown = JSON.parse(window.localStorage.getItem(LET_GO) ?? '[]');
    return Array.isArray(found) ? found.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function noteLetGo(ids: readonly string[]): void {
  try {
    if (ids.length === 0) window.localStorage.removeItem(LET_GO);
    else window.localStorage.setItem(LET_GO, JSON.stringify(ids.slice(-MOST_LET_GO)));
  } catch {
    // Private windows refuse. The copy is then offered once more, and can be discarded.
  }
}
