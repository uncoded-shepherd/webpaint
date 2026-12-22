import type { TextAlignment, TextStyle } from '@app/engine';
import type { EditorStore } from '../state/store.ts';
import type { Command, Shortcut } from './command.ts';

function setStyle(store: EditorStore, patch: Partial<TextStyle>): void {
  store.updateSettings({ textStyle: { ...store.engine.settings.textStyle, ...patch } });
}

const toggle = (
  id: string,
  label: string,
  key: Shortcut['key'],
  name: 'isBold' | 'isItalic' | 'isUnderlined',
): Command => ({
  id: `text.${id}`,
  label,
  group: 'text',
  section: 1,
  shortcuts: [{ key, mod: true }],
  isChecked: ({ settings }) => settings.textStyle[name],
  isEnabled: ({ settings }) => settings.tool === 'text',
  run: ({ store }) => {
    setStyle(store, { [name]: !store.engine.settings.textStyle[name] });
  },
});

const align = (id: string, label: string, alignment: TextAlignment): Command => ({
  id: `text.${id}`,
  label,
  group: 'text',
  section: 2,
  isChecked: ({ settings }) => settings.textStyle.alignment === alignment,
  isEnabled: ({ settings }) => settings.tool === 'text',
  run: ({ store }) => {
    setStyle(store, { alignment });
  },
});

/** An open box takes a change of the text style for what is selected in it. */
export const textCommands: readonly Command[] = [
  toggle('bold', 'Bold', 'b', 'isBold'),
  toggle('italic', 'Italic', 'i', 'isItalic'),
  toggle('underline', 'Underline', 'u', 'isUnderlined'),
  align('alignLeft', 'Align left', 'left'),
  align('alignCenter', 'Align center', 'centre'),
  align('alignRight', 'Align right', 'right'),
  {
    id: 'text.finish',
    label: 'Finish text',
    group: 'text',
    section: 3,
    shortcuts: [{ key: 'enter', mod: true }],
    isEnabled: (state) => state.isEditingText,
    run: ({ actions }) => {
      actions.text.finishEditing();
    },
  },
];
