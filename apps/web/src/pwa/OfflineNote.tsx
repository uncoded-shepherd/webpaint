import { useSyncExternalStore } from 'react';
import { useAppState, useStore } from '../state/storeContext.ts';
import type { Offline } from './offline.ts';
import { offline as theOne } from './offline.ts';
import './offline.css';

const inMegabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;

/** One quiet line in the status bar. An update matters more than the rest. */
export function OfflineNote({ offline = theOne }: { readonly offline?: Offline }) {
  const store = useStore();
  const { status, missingBytes, hasUpdate, isUpdateStuck } = useSyncExternalStore(
    offline.subscribe,
    offline.getState,
  );
  const isUnsaved = useAppState((state) => state.isUnsaved);
  return (
    <span
      className={
        status === 'ready' && !hasUpdate && !isUpdateStuck
          ? 'offline-note is-ready'
          : 'offline-note'
      }
      role="status"
    >
      {hasUpdate ? (
        isUnsaved ? (
          'New version: save, then reload'
        ) : (
          <button
            type="button"
            onClick={() => {
              void offline.update(() => store.getState().isUnsaved);
            }}
          >
            Reload to update
          </button>
        )
      ) : isUpdateStuck ? (
        <button
          type="button"
          title="A newer version could not be stored in this browser. This one goes on working. Free some disk space, then try again."
          onClick={() => {
            offline.retryUpdate();
          }}
        >
          Update failed: try again
        </button>
      ) : status === 'ask' ? (
        <button
          type="button"
          onClick={() => {
            offline.agree();
          }}
        >
          Get offline files ({inMegabytes(missingBytes)})
        </button>
      ) : status === 'ready' ? (
        'Ready for offline use'
      ) : null}
    </span>
  );
}
