import { TOOL_GROUPS, TOOL_KINDS } from '@app/engine';
import { describe, expect, it, vi } from 'vitest';
import type { Shortcut } from '../src/commands/command.ts';
import { COMMANDS, commandById } from '../src/commands/commands.ts';
import { commandForKey, matchesShortcut, shortcutLabel } from '../src/commands/shortcuts.ts';
import type { Platform } from '../src/commands/shortcuts.ts';
import { dot, newContext, newStore } from './context.ts';

const press = (shortcut: Shortcut, platform: Platform) => ({
  key: shortcut.key,
  code: shortcut.key,
  metaKey: platform === 'mac' && shortcut.mod === true,
  ctrlKey: shortcut.ctrl === true || (platform === 'other' && shortcut.mod === true),
  altKey: shortcut.alt === true,
  shiftKey: shortcut.shift === true,
});

describe('The command table', () => {
  it('Has every key of the reference that a browser leaves to the page', () => {
    const { mod, alt, shift } = { mod: true, alt: true, shift: true };
    const keys: Record<string, Shortcut> = {
      'file.open': { key: 'o', mod },
      'file.save': { key: 's', mod },
      'file.export': { key: 'e', mod, shift },
      'file.print': { key: 'p', mod },
      'edit.copyImage': { key: 'KeyC', mod, alt },
      'edit.undo': { key: 'z', mod },
      'edit.redo': { key: 'z', mod, shift },
      'edit.cut': { key: 'x', mod },
      'edit.copy': { key: 'c', mod },
      'edit.paste': { key: 'v', mod },
      'edit.pasteAndFit': { key: 'v', mod, shift },
      'edit.selectAll': { key: 'a', mod },
      'edit.deselect': { key: 'a', mod, shift },
      'edit.invertSelection': { key: 'i', mod, shift },
      'image.crop': { key: 'k', mod },
      'image.rotateRight': { key: ']', mod },
      'image.rotateLeft': { key: '[', mod },
      'image.invert': { key: 'KeyI', mod, alt },
      'view.zoomIn': { key: '+', mod },
      'view.zoomOut': { key: '-', mod },
      'view.actualSize': { key: '0', mod },
      'view.fit': { key: '9', mod },
      'view.pixelGrid': { key: "'", mod },
      'view.snap': { key: "'", mod, shift },
      'view.moveToolbar': { key: 'KeyT', mod, alt },
      'color.picker': { key: 'c', mod, shift },
      'text.bold': { key: 'b', mod },
      'text.italic': { key: 'i', mod },
      'text.underline': { key: 'u', mod },
      'tools.larger': { key: ']' },
      'tools.smaller': { key: '[' },
      // A browser needs these for itself. docs/PARITY.md has the list.
      'image.trim': { key: 'KeyK', mod, alt },
      'image.size': { key: 'KeyR', mod, alt },
      'tools.signature': { key: 'KeyS', mod, alt },
      'pages.previous': { key: 'ArrowLeft', alt },
      'pages.next': { key: 'ArrowRight', alt },
    };
    for (const [id, shortcut] of Object.entries(keys)) {
      expect(commandById(id).shortcuts, id).toContainEqual(shortcut);
    }
    expect(commandById('color.swap').shortcuts).toEqual([{ key: 'x' }, { key: 'x', mod, shift }]);
  });

  it('No two commands share an id', () => {
    const ids = COMMANDS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(['mac', 'other'] as const)('Every shortcut reaches its own command on %s', (platform) => {
    for (const command of COMMANDS) {
      for (const shortcut of command.shortcuts ?? []) {
        expect(commandForKey(COMMANDS, press(shortcut, platform), platform)?.id).toBe(command.id);
      }
    }
  });

  it('Every command has a label in every state', () => {
    const ctx = newContext();
    const check = () => {
      for (const { id, label } of COMMANDS) {
        const text = typeof label === 'string' ? label : label(ctx.store.getState());
        expect(text.trim(), id).not.toBe('');
      }
    };
    check();
    dot(ctx);
    check();
  });

  it('Every enabled command runs, and the table never offers one that cannot', async () => {
    for (const command of COMMANDS) {
      const ctx = newContext();
      // Something to undo and something to redo.
      dot(ctx, 4, 4);
      dot(ctx, 9, 9);
      commandById('edit.undo').run(ctx);
      if (!command.isEnabled(ctx.store.getState())) continue;
      await command.run(ctx);
    }
  });

  it('An unknown id is a bug, not a no-op', () => {
    expect(() => commandById('no.such')).toThrow();
  });
});

describe('Undo and redo', () => {
  it('Are off with no history and name the step they would take', () => {
    const ctx = newContext();
    const undo = commandById('edit.undo');
    const redo = commandById('edit.redo');
    const name = (command: typeof undo) =>
      typeof command.label === 'string' ? command.label : command.label(ctx.store.getState());
    expect(undo.isEnabled(ctx.store.getState())).toBe(false);
    expect(name(undo)).toBe('Undo');
    dot(ctx);
    expect(name(undo)).toBe('Undo Pencil');
    undo.run(ctx);
    expect(undo.isEnabled(ctx.store.getState())).toBe(false);
    expect(name(redo)).toBe('Redo Pencil');
    redo.run(ctx);
    expect(redo.isEnabled(ctx.store.getState())).toBe(false);
  });

  it('Belong to an open text box, also with no step to take in the picture', () => {
    const ctx = newContext();
    const undo = commandById('edit.undo');
    dot(ctx);
    ctx.store.setEditingText(true);
    vi.mocked(ctx.actions.text.stepTyping).mockReturnValue(true);
    undo.run(ctx);
    commandById('edit.redo').run(ctx);
    expect(vi.mocked(ctx.actions.text.stepTyping).mock.calls).toEqual([['undo'], ['redo']]);
    expect(ctx.actions.text.finishEditing).not.toHaveBeenCalled();
    expect(ctx.store.getState().undoName).toBe('Pencil');
    expect(commandById('edit.redo').isEnabled(ctx.store.getState())).toBe(true);
  });

  it('Wait for a text session that cannot finish', () => {
    const ctx = newContext();
    dot(ctx);
    vi.mocked(ctx.actions.text.finishEditing).mockReturnValue(false);
    commandById('edit.undo').run(ctx);
    expect(ctx.store.getState().undoName).toBe('Pencil');
  });
});

describe('Tools', () => {
  it('There is a command for every tool, checked when it is armed', () => {
    const ctx = newContext();
    for (const tool of TOOL_KINDS) {
      const command = commandById(`tools.${tool}`);
      command.run(ctx);
      expect(ctx.store.getState().settings.tool).toBe(tool);
      expect(command.isChecked?.(ctx.store.getState())).toBe(true);
    }
  });

  it('Shapes opens on all of them, and A and Shapes keep out of each other', () => {
    const ctx = newContext();
    const { store } = ctx;
    const shape = () => store.getState().settings.shapeKind;
    const isOpen = () => store.getState().isOptionsOpen;
    store.setOptionsDocked(true);
    store.setOptionsOpen(false);
    commandById('shape.arrow').run(ctx);
    expect(isOpen(), 'closed by hand stays closed').toBe(false);
    commandById('tools.brush').run(ctx);
    commandById('tools.shape').run(ctx);
    expect([shape(), isOpen()], 'the shapes are what the button is for').toEqual([
      'rectangle',
      true,
    ]);
    commandById('shape.star5').run(ctx);
    commandById('shape.arrow').run(ctx);
    expect(shape()).toBe('arrow');
    commandById('tools.shape').run(ctx);
    expect([shape(), isOpen()]).toEqual(['star5', true]);
    commandById('tools.shape').run(ctx);
    expect(shape()).toBe('star5');
  });

  it('[ and ] change the size of the tool in hand, and of no other', () => {
    const ctx = newContext(newStore({ tool: 'pencil' }));
    const sizes = () => {
      const { pencilSize, brushSize, spraySize } = ctx.store.getState().settings;
      return [pencilSize, brushSize, spraySize];
    };
    const [smaller, larger] = [commandById('tools.smaller'), commandById('tools.larger')];
    expect(larger.isEnabled(ctx.store.getState())).toBe(true);
    larger.run(ctx);
    expect(sizes()).toEqual([2, 2, 17]);
    commandById('tools.spray').run(ctx);
    larger.run(ctx);
    expect(sizes()).toEqual([2, 2, 19]);
    commandById('tools.brush').run(ctx);
    smaller.run(ctx);
    expect(sizes()).toEqual([2, 1, 19]);
  });

  it('A group on the rail has at most 6 tools', () => {
    expect(TOOL_GROUPS.flat()).toHaveLength(TOOL_KINDS.length);
    for (const group of TOOL_GROUPS) expect(group.length).toBeLessThanOrEqual(6);
  });

  it('X swaps the colors and is not an undo step', () => {
    const ctx = newContext();
    const { foreground, background } = ctx.store.getState().colours;
    commandById('color.swap').run(ctx);
    expect(ctx.store.getState().colours).toEqual({
      foreground: background,
      background: foreground,
    });
    expect(ctx.store.getState().undoName).toBeNull();
  });
});

describe('Text', () => {
  it('The menu sets the style, and only with the text tool', () => {
    const ctx = newContext();
    const bold = commandById('text.bold');
    expect(bold.isEnabled(ctx.store.getState())).toBe(false);
    ctx.store.selectTool('text');
    expect(bold.isEnabled(ctx.store.getState())).toBe(true);
    bold.run(ctx);
    commandById('text.alignRight').run(ctx);
    const state = ctx.store.getState();
    expect(state.settings.textStyle).toMatchObject({ isBold: true, alignment: 'right' });
    expect(bold.isChecked?.(state)).toBe(true);
    expect(commandById('text.alignLeft').isChecked?.(state)).toBe(false);
    bold.run(ctx);
    expect(ctx.store.getState().settings.textStyle.isBold).toBe(false);
  });
});

describe('Shortcuts', () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);

  it('Mod is Command on a Mac and Ctrl elsewhere, and only that one', () => {
    const save: Shortcut = { key: 's', mod: true };
    expect(matchesShortcut(key({ key: 's', metaKey: true }), save, 'mac')).toBe(true);
    expect(matchesShortcut(key({ key: 's', ctrlKey: true }), save, 'mac')).toBe(false);
    expect(matchesShortcut(key({ key: 's', ctrlKey: true }), save, 'other')).toBe(true);
    expect(matchesShortcut(key({ key: 's', metaKey: true }), save, 'other')).toBe(false);
  });

  it('An extra modifier is another shortcut', () => {
    const undo: Shortcut = { key: 'z', mod: true };
    const event = key({ key: 'Z', ctrlKey: true, shiftKey: true });
    expect(matchesShortcut(event, undo, 'other')).toBe(false);
    expect(matchesShortcut(event, { ...undo, shift: true }, 'other')).toBe(true);
  });

  it('With Alt the physical key counts, since Option types another character', () => {
    const one: Shortcut = { key: 'Digit1', alt: true };
    const event = key({ key: '¡', code: 'Digit1', altKey: true });
    expect(matchesShortcut(event, one, 'mac')).toBe(true);
  });

  it('Menus show symbols on a Mac and words elsewhere', () => {
    const shortcut: Shortcut = { key: 'z', mod: true, shift: true };
    expect(shortcutLabel(shortcut, 'mac')).toBe('⇧⌘Z');
    expect(shortcutLabel(shortcut, 'other')).toBe('Ctrl+Shift+Z');
    expect(shortcutLabel({ key: 'KeyT', mod: true, alt: true }, 'other')).toBe('Ctrl+Alt+T');
    expect(newStore().getState().undoName).toBeNull();
  });
});
