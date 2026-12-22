import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Offline, OfflineState } from '../src/pwa/offline.ts';
import { OfflineNote } from '../src/pwa/OfflineNote.tsx';
import { StoreContext } from '../src/state/storeContext.ts';
import { newContext, dot, newStore } from './context.ts';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

async function show(state: Partial<OfflineState>) {
  const store = newStore();
  const whole: OfflineState = {
    status: 'none',
    missingBytes: 0,
    hasUpdate: false,
    isUpdateStuck: false,
    ...state,
  };
  const offline = {
    subscribe: () => () => undefined,
    getState: () => whole,
    agree: vi.fn(),
    update: vi.fn(() => Promise.resolve()),
    retryUpdate: vi.fn(),
  };
  const root = document.createElement('div');
  await act(async () => {
    createRoot(root).render(
      <StoreContext value={store}>
        <OfflineNote offline={offline as unknown as Offline} />
      </StoreContext>,
    );
    await Promise.resolve();
  });
  return { root, store, offline, button: () => root.querySelector('button') };
}

it('Says nothing until there is something to say', async () => {
  const { root } = await show({});
  expect(root.textContent).toBe('');
});

it('Says when the app is ready for offline use', async () => {
  const { root, button } = await show({ status: 'ready' });
  expect(root.textContent).toBe('Ready for offline use');
  expect(button()).toBeNull();
});

it('Says how much there is to fetch, and fetches on a click', async () => {
  const { button, offline } = await show({ status: 'ask', missingBytes: 8_400_000 });
  expect(button()?.textContent).toBe('Get offline files (8 MB)');
  button()?.click();
  expect(offline.agree).toHaveBeenCalledOnce();
});

it('Says when an update keeps failing, and tries again on a click', async () => {
  const { button, offline } = await show({ status: 'ready', isUpdateStuck: true });
  expect(button()?.textContent).toBe('Update failed: try again');
  expect(button()?.title).toContain('This one goes on working.');
  button()?.click();
  expect(offline.retryUpdate).toHaveBeenCalledOnce();
});

it('Offers a reload for an update, but not over unsaved work', async () => {
  const { root, store, button, offline } = await show({ status: 'ready', hasUpdate: true });
  expect(button()?.textContent).toBe('Reload to update');
  button()?.click();
  expect(offline.update).toHaveBeenCalledOnce();
  act(() => {
    dot(newContext(store));
  });
  expect(button()).toBeNull();
  expect(root.textContent).toBe('New version: save, then reload');
});
