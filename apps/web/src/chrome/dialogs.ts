import type { PointerButton } from '@app/engine';
import type { DialogActions, DialogName } from '../commands/actions.ts';

export interface Message {
  readonly id: number;
  readonly text: string;
  readonly recovery: string | undefined;
}
export interface Question {
  readonly title: string;
  readonly text: string;
  readonly yes: string;
  readonly no: string;
  /** Which answer throws something away. */
  readonly danger: 'yes' | 'no';
}
export interface DialogState {
  readonly open: DialogName | null;
  /** Which of the two colors the picker changes. */
  readonly picking: PointerButton;
  readonly message: Message | null;
  readonly question: Question | null;
  /** What a slow job is doing, in words. */
  readonly busy: string | null;
  /** Something to know in passing, on the status line for a while. */
  readonly hint: string | null;
  /** The tool a key has just armed. */
  readonly armed: { readonly id: number; readonly name: string } | null;
}

const HINT_SHOWN_FOR = 8000;
const ARMED_SHOWN_FOR = 1200;

/** Which dialog is open, and what the app has to say. Chrome draws it. */
export class Dialogs implements DialogActions {
  private state: DialogState = {
    open: null,
    picking: 'primary',
    message: null,
    question: null,
    busy: null,
    hint: null,
    armed: null,
  };
  private readonly listeners = new Set<() => void>();
  private answer: ((isYes: boolean | null) => void) | null = null;
  private messages = 0;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;
  private armedTimer: ReturnType<typeof setTimeout> | undefined;

  readonly getState = (): DialogState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** A modal dialog has the keyboard. */
  get isModal(): boolean {
    const { open, question } = this.state;
    return question !== null || (open !== null && open !== 'colorPicker');
  }

  show(dialog: DialogName): void {
    // The color picker is a panel, and its command closes it again.
    const isShown = dialog === 'colorPicker' && this.state.open === dialog;
    this.update({ open: isShown ? null : dialog, message: null });
  }
  /** Open the picker for one color, or close it when it already shows that one. */
  pickColour(picking: PointerButton): void {
    const { open } = this.state;
    const isShown = open === 'colorPicker' && this.state.picking === picking;
    this.update({ open: isShown ? null : 'colorPicker', picking });
  }
  close(): void {
    this.update({ open: null });
  }

  report(text: string, recovery?: string): void {
    this.messages += 1;
    this.update({ message: { id: this.messages, text, recovery } });
  }
  dismissMessage(): void {
    this.update({ message: null });
  }

  /** Ask yes or no. A question that is still open counts as answered with no. */
  async confirm(question: Question): Promise<boolean> {
    return (await this.ask(question)) ?? false;
  }
  /** The same, but `null` when the question was closed and not answered. */
  ask(question: Question): Promise<boolean | null> {
    this.answer?.(null);
    this.update({ question });
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }
  reply(isYes: boolean | null): void {
    const { answer } = this;
    this.answer = null;
    this.update({ question: null });
    answer?.(isYes);
  }

  mention(hint: string): void {
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => {
      this.update({ hint: null });
    }, HINT_SHOWN_FOR);
    this.update({ hint });
  }

  /** For a hint that is no longer true. */
  unsay(hint: string): void {
    if (this.state.hint === hint) this.update({ hint: null });
  }

  /** Shows the name of a tool by the canvas for a moment. */
  nameTool(name: string): void {
    clearTimeout(this.armedTimer);
    this.armedTimer = setTimeout(() => {
      this.update({ armed: null });
    }, ARMED_SHOWN_FOR);
    this.messages += 1;
    this.update({ armed: { id: this.messages, name } });
  }

  setBusy(busy: string | null): void {
    this.update({ busy });
  }

  private update(patch: Partial<DialogState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }
}
