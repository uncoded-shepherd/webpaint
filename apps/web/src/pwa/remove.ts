import type { BuildList } from './protocol.ts';
import { cachePrefix } from './protocol.ts';

// The way out. Published as sw.js, it takes the place of the worker that people
// already have, deletes what that kept, and removes itself. It answers for
// nothing, so from its first moment every request goes to the server.

declare const __BUILD_LIST__: BuildList;

interface Lasting extends Event {
  waitUntil(work: Promise<unknown>): void;
}
const scope = self as unknown as {
  oninstall: (event: Lasting) => void;
  onactivate: (event: Lasting) => void;
  readonly registration: ServiceWorkerRegistration;
  skipWaiting(): Promise<void>;
};

async function remove(): Promise<void> {
  const ours = cachePrefix(__BUILD_LIST__.prefix, scope.registration.scope);
  for (const name of await caches.keys()) if (name.startsWith(ours)) await caches.delete(name);
  await scope.registration.unregister();
}

scope.oninstall = (event) => {
  event.waitUntil(scope.skipWaiting());
};
scope.onactivate = (event) => {
  event.waitUntil(remove());
};
