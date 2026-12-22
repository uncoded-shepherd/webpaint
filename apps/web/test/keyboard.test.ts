import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleKeys } from '../src/canvas/keyboard.ts';
import { COMMANDS } from '../src/commands/commands.ts';
import { newContext } from './context.ts';

function setUp() {
  const { store, actions } = newContext();
  const run = vi.fn();
  const cancel = vi.fn();
  let isBlocked = false;
  const onKey = handleKeys({
    store,
    actions,
    commands: COMMANDS,
    platform: 'other',
    run: (command) => run(command.id),
    cancel,
    isBlocked: () => isBlocked,
    nudge: vi.fn(),
  });
  const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.addEventListener('keydown', (e) => onKey(e as KeyboardEvent), { once: true });
    target.dispatchEvent(event);
    return event;
  };
  return { run, cancel, press, block: () => (isBlocked = true) };
}

beforeEach(() => {
  document.body.replaceChildren();
});
const add = (html: string): Element => {
  document.body.innerHTML = html;
  return document.body.firstElementChild!;
};

describe('Keys', () => {
  it('Arm a tool, and stop the browser from using the key', () => {
    const { run, press } = setUp();
    expect(press('b').defaultPrevented).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith('tools.brush');
  });

  it('Belong to a text field while someone types in it', () => {
    const { run, press } = setUp();
    const field = add('<input type="text">');
    for (const key of ['b', 'x', 'Delete', 'Enter', 'Escape']) press(key, {}, field);
    press('z', { ctrlKey: true }, field);
    press('a', { ctrlKey: true }, field);
    expect(run).not.toHaveBeenCalled();
    press('s', { ctrlKey: true }, field);
    expect(run, 'saving is not typing').toHaveBeenCalledExactlyOnceWith('file.save');
  });

  it('Still arm tools after a slider was used', () => {
    const { run, press } = setUp();
    press('b', {}, add('<input type="range">'));
    expect(run).toHaveBeenCalledWith('tools.brush');
  });

  it('Never reach the browser’s page zoom, even at the last step', () => {
    const { press } = setUp();
    for (const key of ['=', '-', '0', '9']) {
      expect(press(key, { ctrlKey: true }).defaultPrevented, `Ctrl+${key}`).toBe(true);
    }
  });

  it('Do nothing under a dialog', () => {
    const { run, cancel, press, block } = setUp();
    block();
    expect(press('b').defaultPrevented).toBe(false);
    press('Escape');
    expect(run).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('Leave paste to the browser, which then hands over the picture', () => {
    const { run, press } = setUp();
    expect(press('v', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('Leave the browser’s own shortcuts alone', () => {
    const { press } = setUp();
    for (const key of ['t', 'w', 'l', 'r']) {
      expect(press(key, { ctrlKey: true }).defaultPrevented, `Ctrl+${key}`).toBe(false);
    }
  });

  it('Escape cancels; a held key arms only once', () => {
    const { run, cancel, press } = setUp();
    press('Escape');
    expect(cancel).toHaveBeenCalledOnce();
    press('b', { repeat: true });
    expect(run).not.toHaveBeenCalled();
  });
});
