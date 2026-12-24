import { createContext, useContext } from 'react';
import { CanvasView } from './canvas/canvasView.ts';
import { handleKeys } from './canvas/keyboard.ts';
import { Dialogs } from './chrome/dialogs.ts';
import type { AppActions } from './commands/actions.ts';
import type { Command, CommandContext } from './commands/command.ts';
import { COMMANDS } from './commands/commands.ts';
import { REMOVE_KEPT } from './commands/help.ts';
import { keepClosedAreas, resizeCanvas } from './commands/image.ts';
import { land } from './commands/land.ts';
import { nameOfArmed } from './commands/tools.ts';
import type { Platform } from './commands/shortcuts.ts';
import { Clipboard, imageIn } from './io/clipboard.ts';
import { Files } from './io/files.ts';
import { PageView } from './pages/pageView.ts';
import { Thumbnails } from './pages/thumbnails.ts';
import { Recovery } from './io/recovery.ts';
import { deleteAllSignatures, setKeepsSignatures } from './io/signatures.ts';
import type { EditorStore } from './state/store.ts';
import { Text } from './text/text.ts';

export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * The parts of the app that are not React, joined up once. Components reach
 * them through `useEditor`.
 */
export class Editor implements CommandContext {
  readonly dialogs = new Dialogs();
  readonly view: CanvasView;
  readonly text: Text;
  readonly files: Files;
  readonly thumbnails: Thumbnails;
  /** One page, or (a trial) all of them one under another. */
  readonly pageView: PageView;
  readonly clipboard: Clipboard;
  readonly recovery: Recovery;
  readonly actions: AppActions;
  readonly platform: Platform = /Mac|iPhone|iPad/.test(navigator.platform) ? 'mac' : 'other';
  private showContextMenu: ((at: MenuPoint) => void) | null = null;
  private isShiftHeld = false;
  private hasSeenLift = false;

  constructor(readonly store: EditorStore) {
    const { dialogs } = this;
    const wide = matchMedia('(min-width: 721px)');
    const dock = (): void => {
      store.setOptionsDocked(wide.matches);
    };
    dock();
    if (!wide.matches) store.setOptionsOpen(false);
    wide.addEventListener('change', dock);
    this.text = new Text(
      store,
      this.platform === 'mac',
      (message, recovery) => {
        dialogs.report(message, recovery);
      },
      (text) => {
        dialogs.mention(text);
        const { revision } = store;
        const stop = store.subscribe(() => {
          if (store.revision === revision) return;
          stop();
          dialogs.unsay(text);
        });
      },
    );
    const text = this.text.editor;
    const landAll = (): boolean => {
      this.view.finishPress();
      return land(this);
    };
    const keepWork = (): Promise<boolean> => this.recovery.keepNow();
    this.view = new CanvasView({
      store,
      text,
      onContextMenu: (x, y) => {
        this.showContextMenu?.({ x, y });
      },
      onLift: () => {
        // Once is enough: after that it is how the tool works.
        if (!this.hasSeenLift) dialogs.mention('The gap is filled with Color 2.');
        this.hasSeenLift = true;
      },
      onResizeCanvas: (size) => {
        resizeCanvas(this, size);
      },
      onPageEdge: (edge) => {
        const id = { previous: 'pages.previous', next: 'pages.next', add: 'pages.add' }[edge];
        const command = COMMANDS.find((candidate) => candidate.id === id);
        if (command) this.run(command);
      },
      pressBeside: (at) => {
        const index = this.pageView.pressBeside(at);
        if (index < 0) return false;
        void this.files.goToPage(index);
        return true;
      },
    });
    this.text.attach(this.view);
    this.files = new Files({
      store,
      dialogs,
      land: landAll,
      onReplaced: () => {
        // In the column, the page that comes in keeps the zoom and its place.
        if (this.pageView.mode === 'one') this.view.zoomToFit();
        this.view.refreshPicture();
      },
      keepWork,
      isBusy: () => this.view.isBusy,
      onNewDocument: () => {
        this.recovery.letGo();
        this.pageView.setMode('one');
      },
    });
    this.thumbnails = new Thumbnails(this.files.pages);
    const { view } = this;
    this.pageView = new PageView(this.files.pages, {
      get origin() {
        return { x: view.viewport.originX, y: view.viewport.originY };
      },
      get scale() {
        return view.viewport.scale;
      },
      get height() {
        return view.viewport.height;
      },
      setAround: (room) => {
        view.setAround(room);
      },
      placeAt: (x, y) => {
        view.placeAt(x, y);
      },
      keepZoom: () => {
        view.keepZoom();
      },
    });
    // First of the listeners: the column is placed after it knows where the page went.
    view.onReadout(() => {
      this.pageView.noteView();
    });
    store.onDirty(() => {
      this.thumbnails.noteEdit();
    });
    this.clipboard = new Clipboard({ store, dialogs, view: this.view, land: landAll, keepWork });
    this.recovery = new Recovery({
      store,
      dialogs,
      files: this.files,
      isBusy: () => this.view.isBusy,
      finishPress: () => {
        this.view.finishPress();
      },
    });
    this.actions = {
      kept: { remove: () => this.removeKept() },
      files: this.files,
      pages: this.files,
      clipboard: this.clipboard,
      view: this.view,
      text,
      dialogs,
    };
  }

  /** Everything the app has put in this browser that is about its user. */
  private async removeKept(): Promise<void> {
    const { dialogs, store, recovery } = this;
    const isSure = await dialogs.confirm({
      title: `${REMOVE_KEPT}?`,
      text: 'This deletes the unsaved pictures this browser has kept, your signatures and your recent colors. The picture that is open stays as it is.',
      yes: 'Remove',
      no: 'Cancel',
      danger: 'yes',
    });
    if (!isSure) return;
    setKeepsSignatures(false);
    store.forgetRecentColours();
    const removed = await Promise.allSettled([recovery.removeLeftBehind(), deleteAllSignatures()]);
    if (removed.every(({ status }) => status === 'fulfilled')) {
      dialogs.report('Removed.', 'Nothing of yours is kept in this browser now.');
    } else {
      dialogs.report(
        'Not everything could be removed.',
        'Delete the data of this site in the settings of the browser.',
      );
    }
  }

  /** For the component that draws the context menu. */
  onContextMenu(show: (at: MenuPoint) => void): () => void {
    this.showContextMenu = show;
    return () => {
      this.showContextMenu = null;
    };
  }

  readonly run = (command: Command): void => {
    if (command.isEnabled(this.store.getState())) void command.run(this);
  };

  /** A key that arms another tool changes only a button at the edge, so the canvas names it. */
  private runFromKey(command: Command): void {
    const { engine } = this.store;
    const before = nameOfArmed(engine.settings);
    this.run(command);
    const after = nameOfArmed(engine.settings);
    if (after !== before) this.dialogs.nameTool(after);
  }

  /** Escape gets out of everything that is half done, and lets go of the selection. */
  cancel(): void {
    const { store, view, dialogs } = this;
    const { engine } = store;
    if (dialogs.getState().message) dialogs.dismissMessage();
    view.abandon();
    store.noteChange(engine.cancelStroke());
    store.noteChange(engine.discardFloating());
    if (engine.selection) store.noteVisualChange(engine.deselect());
    keepClosedAreas(this);
    store.tuckOptions();
    if (dialogs.getState().open === 'colorPicker') dialogs.close();
    view.focus();
  }

  /** The keyboard, the clipboard, dropped files and leaving the page. */
  listen(): () => void {
    const { store, dialogs, view, clipboard, files } = this;
    const stop = new AbortController();
    const { signal } = stop;
    const onKey = handleKeys({
      store,
      actions: this.actions,
      commands: COMMANDS,
      platform: this.platform,
      run: (command) => {
        this.runFromKey(command);
      },
      cancel: () => {
        this.cancel();
      },
      isBlocked: () => dialogs.isModal,
      nudge: (dx, dy) => {
        view.commit(store.engine.nudgeFloating(dx, dy));
      },
    });
    window.addEventListener('keydown', onKey, { signal });
    // The paste event does not say whether Shift was down.
    const onShift = (event: KeyboardEvent): void => {
      this.isShiftHeld = event.shiftKey;
    };
    window.addEventListener('keydown', onShift, { signal, capture: true });
    window.addEventListener('keyup', onShift, { signal, capture: true });

    window.addEventListener(
      'paste',
      (event) => {
        const { target, clipboardData } = event;
        const isTyping = target instanceof Element && target.closest('input, textarea') !== null;
        if (isTyping || dialogs.isModal || !clipboardData) return;
        event.preventDefault();
        void clipboard.pasteFrom(clipboardData, this.isShiftHeld);
      },
      { signal },
    );

    window.addEventListener(
      'dragover',
      (event) => {
        // Without this the browser would leave the page to show the file.
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = dialogs.isModal ? 'none' : 'copy';
      },
      { signal },
    );
    window.addEventListener(
      'drop',
      (event) => {
        event.preventDefault();
        const { dataTransfer, clientX, clientY } = event;
        const file = dataTransfer && imageIn(dataTransfer);
        if (!file || dialogs.isModal) return;
        if (!file.type.startsWith('image/')) {
          void files.openFile(file);
          return;
        }
        void clipboard.placeFile(file, {
          growToFit: true,
          ...view.dropPoint(clientX, clientY),
        });
      },
      { signal },
    );

    window.addEventListener(
      'beforeunload',
      (event) => {
        if (store.getState().isUnsaved) event.preventDefault();
      },
      { signal },
    );
    const stopKeeping = this.recovery.start();
    void this.recovery.offer();
    return () => {
      stopKeeping();
      stop.abort();
    };
  }
}

export const EditorContext = createContext<Editor | null>(null);

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('No editor above this component.');
  return editor;
}
