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

export interface RecoveryOptions {
  readonly store: EditorStore;
  readonly dialogs: Dialogs;
  readonly files: Files;
  /** A stroke is being drawn: come back later. */
  isBusy(): boolean;
}

/**
 * Keeps a copy of unsaved work in this browser, and offers it back after a
 * crash. This is not saving: the copy goes as soon as the work is saved or let go.
 */
export class Recovery {
  private readonly table = new Table<Draft>('recovery');
  private readonly id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  private kept = -1;
  private isWriting = false;
  private hasDraft = false;
  private hasOffered = false;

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
    document.addEventListener('visibilitychange', onHide);
    const stop = store.subscribe(() => {
      if (!store.getState().isUnsaved && this.hasDraft) void this.forget();
    });
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      stop();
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
      const answer = await dialogs.ask({
        title: 'Restore your last picture?',
        text: `"${draft.name}" was not saved when this page was closed on ${when(draft.savedAt)}.`,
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
          await this.keep();
        } catch {
          dialogs.report('That picture could not be restored.');
        }
      }
      await this.table.delete(draft.id).catch(() => undefined);
      if (answer) return;
    }
  }

  /** Write a copy, if there is anything new to keep. */
  async keep(): Promise<void> {
    const { store, files } = this.options;
    const { revision, engine } = store;
    if (!store.getState().isUnsaved || revision === this.kept || this.isWriting) return;
    if (this.options.isBusy()) return;
    this.isWriting = true;
    try {
      await this.table.put({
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
      });
      this.kept = revision;
      this.hasDraft = true;
    } catch {
      // No room, or a private window. There is nothing the user could do about it
      // now, and saving still works.
    } finally {
      this.isWriting = false;
    }
    // Saved or let go while the copy was being written.
    if (!store.getState().isUnsaved && this.hasDraft) await this.forget();
  }

  private async forget(): Promise<void> {
    this.hasDraft = false;
    this.kept = -1;
    await this.table.delete(this.id).catch(() => undefined);
  }

  private async orphans(): Promise<Draft[]> {
    const drafts = await this.table.all();
    if (drafts.length === 0) return drafts;
    const open = await openPages(drafts.map(({ id }) => id));
    return drafts
      .filter(({ id }) => id !== this.id && !open.has(id))
      .sort((a, b) => b.savedAt - a.savedAt);
  }
}

const CHANNEL = storageKey('drafts');
const WHO = 'who is there?';
/** Not there on a page that came over plain HTTP. */
const locks = (): LockManager | undefined => (navigator as { locks?: LockManager }).locks;

/** The drafts whose pages are still open. */
async function openPages(ids: readonly string[]): Promise<Set<string>> {
  const manager = locks();
  if (manager) {
    const held = new Set((await manager.query()).held?.map(({ name }) => name));
    return new Set(ids.filter((id) => held.has(lockName(id))));
  }
  // Second best, as a page the browser has put to sleep does not answer.
  const open = new Set<string>();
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
