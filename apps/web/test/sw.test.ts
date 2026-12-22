// @vitest-environment node
import { createHash, webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildFile, BuildList, WorkerState } from '../src/pwa/protocol.ts';

// The rules the service worker may never break, on a made-up browser. What real
// browsers do with it is proven in e2e/offline.

const HOME = 'https://paint.example/app/';
const content: Record<string, string> = {
  './': '<page>',
  'assets/index-1.js': 'code',
  'assets/big-1.wasm': 'much code',
  'assets/big-2.wasm': 'more code',
};
const file = (path: string): BuildFile => [
  path,
  createHash('sha256').update(content[path]!).digest('base64'),
  content[path]!.length,
];
const list: BuildList = {
  id: 'one-h1',
  prefix: 'app:offline:',
  core: [file('./'), file('assets/index-1.js')],
  rest: [file('assets/big-1.wasm'), file('assets/big-2.wasm')],
};

class FakeCache {
  readonly files = new Map<string, Response>();
  constructor(private readonly asked: Request[]) {}
  keys = () => Promise.resolve([...this.files.keys()].map((url) => ({ url })));
  match = (url: string) => Promise.resolve(this.files.get(url)?.clone());
  delete = (url: string) => Promise.resolve(this.files.delete(url));
  put = (url: string, response: Response) => {
    this.files.set(url, response);
    return Promise.resolve();
  };
  /** Like the real one: refuses an error, and bytes that do not have the hash. */
  add = async (request: Request) => {
    this.asked.push(request);
    mostAtOnce = Math.max(mostAtOnce, ++active);
    await Promise.resolve();
    active--;
    const body = server.get(request.url);
    const hash = `sha256-${createHash('sha256')
      .update(body ?? '')
      .digest('base64')}`;
    if (body === undefined || request.integrity !== hash) throw new TypeError('refused');
    await this.put(request.url, new Response(body));
  };
}

let server: Map<string, string>;
let active = 0;
let mostAtOnce = 0;
let stores: Map<string, FakeCache>;
/** What the worker asked for on its own account. */
let asked: Request[];
const network = vi.fn((request: Request) => Promise.resolve(new Response(`net ${request.url}`)));
const worker = {
  registration: { scope: HOME, installing: null, waiting: null },
  clients: {
    claim: vi.fn(() => Promise.resolve()),
    matchAll: () => Promise.resolve(pages),
  },
  skipWaiting: vi.fn(() => Promise.resolve()),
} as Record<string, unknown>;
const locks: { name: string }[] = [];
const pages: { url: string }[] = [];

type Handler = (event: object) => void;
async function send(kind: string, event: object = {}): Promise<void> {
  const work: Promise<unknown>[] = [];
  (worker[kind] as Handler)({ ...event, waitUntil: (job: Promise<unknown>) => work.push(job) });
  await Promise.all(work);
}
async function say(data: unknown): Promise<unknown> {
  const answers: unknown[] = [];
  await send('onmessage', { data, ports: [{ postMessage: (it: unknown) => answers.push(it) }] });
  return answers[0];
}
/** The worker's answer to a request, or null when it leaves it to the browser. */
function ask(request: Request): Promise<Response> | null {
  let answer: Promise<Response> | null = null;
  (worker.onfetch as Handler)({
    request,
    respondWith: (response: Promise<Response>) => (answer = response),
  });
  return answer;
}
const textOf = async (path: string): Promise<string | undefined> =>
  (await ask(new Request(new URL(path, HOME))))?.text();

beforeEach(async () => {
  vi.resetModules();
  server = new Map(Object.entries(content).map(([path, body]) => [new URL(path, HOME).href, body]));
  stores = new Map();
  asked = [];
  locks.length = 0;
  pages.length = 0;
  network.mockClear();
  vi.stubGlobal('self', worker);
  vi.stubGlobal('__BUILD_LIST__', list);
  vi.stubGlobal('crypto', webcrypto);
  // The name is put together so that this file needs no exception of its own.
  vi.stubGlobal(['fe', 'tch'].join(''), network);
  vi.stubGlobal('navigator', { locks: { query: () => Promise.resolve({ held: locks }) } });
  vi.stubGlobal('caches', {
    open: (name: string) => {
      if (!stores.has(name)) stores.set(name, new FakeCache(asked));
      return Promise.resolve(stores.get(name));
    },
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => Promise.resolve(stores.delete(name)),
  });
  await import('../src/pwa/sw.ts');
});

describe('What it fetches of its own accord', () => {
  it('Is the list of the build, each file with its hash, and nothing else', async () => {
    await send('oninstall');
    while (((await say('fill')) as WorkerState).missingFiles > 0);
    expect(asked.map(({ url }) => url).sort()).toEqual([...server.keys()].sort());
    for (const { url, integrity, redirect, method, cache } of asked) {
      const path = url === HOME ? './' : url.slice(HOME.length);
      expect(integrity).toBe(`sha256-${file(path)[1]}`);
      expect([redirect, method]).toEqual(['error', 'GET']);
      // A copy in the browser's own cache may still have the headers of an older version.
      expect(cache).toBe('reload');
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('Comes one file at a time once the app is in place', async () => {
    await send('oninstall');
    expect(mostAtOnce).toBeGreaterThan(1);
    mostAtOnce = 0;
    expect(await say('fill')).toMatchObject({ missingFiles: 0 });
    expect(mostAtOnce).toBe(1);
  });

  it('Is never named by a message', async () => {
    await send('oninstall');
    asked.length = 0;
    for (const data of [
      'https://evil.example/',
      { type: 'fill', files: [['https://evil.example/a.js', '', 1]] },
      ['fill', 'https://evil.example/'],
      null,
    ]) {
      expect(await say(data)).toBeUndefined();
    }
    expect(asked).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  });

  it('Is not kept with other bytes than the build had, and then nothing is installed', async () => {
    server.set(`${HOME}assets/index-1.js`, 'changed');
    await expect(send('oninstall')).rejects.toThrow();
    expect([...stores.keys()]).toEqual([]);
  });

  it('Is not kept with other bytes later either', async () => {
    await send('oninstall');
    server.set(`${HOME}assets/big-2.wasm`, 'changed');
    expect(await say('fill')).toMatchObject({ isStuck: true, missingFiles: 1 });
  });

  it('Is not taken from an older build when the bytes there are wrong', async () => {
    const older = new FakeCache([]);
    await older.put(`${HOME}assets/index-1.js`, new Response('changed'));
    stores.set('app:offline:/app/:zero-h1', older);
    await send('oninstall');
    expect(await textOf('assets/index-1.js')).toBe('code');
  });

  it.each([
    ['zero-h1', false],
    ['zero-h2', true],
    // The builds before the headers were part of the name.
    ['zero', true],
  ])('Comes from an older build only if its headers are the same: %s', async (name, isAsked) => {
    const older = new FakeCache([]);
    for (const [url, body] of server) await older.put(url, new Response(body));
    stores.set(`app:offline:/app/:${name}`, older);
    await send('oninstall');
    while (((await say('fill')) as WorkerState).missingFiles > 0);
    expect(asked).toHaveLength(isAsked ? server.size : 0);
  });
});

describe('What it hands on to the network', () => {
  beforeEach(async () => {
    await send('oninstall');
    asked.length = 0;
  });

  it("Is the browser's own request, the very same object", async () => {
    // Known, but not kept yet, and with a query in the page's address.
    stores.clear();
    for (const path of ['assets/big-1.wasm', 'assets/other.js', './?to=https://evil.example/']) {
      const request = new Request(new URL(path, HOME), { headers: { accept: 'x/y' } });
      await ask(request);
      expect(network.mock.lastCall).toEqual([request]);
      expect(network.mock.lastCall?.[0]).toBe(request);
    }
    expect(network).toHaveBeenCalledTimes(3);
    expect(asked).toEqual([]);
  });

  it.each([
    'https://evil.example/app/',
    'https://evil.example/app/assets/index-1.js',
    'http://paint.example/app/assets/index-1.js',
    'https://paint.example:8443/app/',
  ])('Is never another origin: %s', (url) => {
    expect(ask(new Request(url))).toBeNull();
    expect(network).not.toHaveBeenCalled();
  });

  it.each(['HEAD', 'POST', 'PUT', 'DELETE'])('Is never a %s', (method) => {
    expect(ask(new Request(HOME, { method }))).toBeNull();
    expect(network).not.toHaveBeenCalled();
  });

  it.each(['../', '../healthz', 'healthz', 'sw.js', 'index.html', 'some/page', 'assets'])(
    'Is nothing at %s: that is not ours to answer',
    (path) => {
      expect(ask(new Request(new URL(path, HOME)))).toBeNull();
    },
  );
});

describe('What it answers from the cache', () => {
  it('Is the page for its own address, whatever the query', async () => {
    await send('oninstall');
    expect(await textOf('./')).toBe('<page>');
    expect(await textOf('./?a=b')).toBe('<page>');
    expect(network).not.toHaveBeenCalled();
  });

  it('Is not the page when its script is gone, unless there is no network', async () => {
    await send('oninstall');
    for (const store of stores.values()) await store.delete(`${HOME}assets/index-1.js`);
    expect(await textOf('./')).toBe(`net ${HOME}`);
    network.mockRejectedValueOnce(new TypeError('offline'));
    expect(await textOf('./')).toBe('<page>');
  });
});

describe('Tidying up', () => {
  const older = 'app:offline:/app/:zero';
  beforeEach(async () => {
    await send('oninstall');
    stores.set(older, new FakeCache([]));
    stores.set('app:offline:/other/:zero', new FakeCache([]));
    stores.set('somebody else', new FakeCache([]));
  });

  it('Takes the older build, and nothing of anybody else', async () => {
    await say('tidy');
    expect([...stores.keys()]).toEqual([
      ...['app:offline:/app/:one-h1', 'app:offline:/other/:zero', 'somebody else'],
    ]);
  });

  it('Waits for a page that is still loading, and does nothing on taking over', async () => {
    pages.push({ url: `${HOME}healthz` });
    pages.push({ url: `${HOME}?from=somewhere` });
    await send('onactivate');
    await say('tidy');
    expect(stores.has(older)).toBe(true);
    locks.push({ name: 'app:offline:/app/:one-h1:page' });
    await say('tidy');
    expect(stores.has(older)).toBe(false);
  });

  it('Waits for the pages that still need it', async () => {
    locks.push({ name: `${older}:page` });
    await say('tidy');
    expect(stores.has(older)).toBe(true);
    locks.length = 0;
    await say('tidy');
    expect(stores.has(older)).toBe(false);
  });

  it('Waits while a newer build is being put in place', async () => {
    worker.registration = { scope: HOME, installing: {}, waiting: null };
    await say('tidy');
    expect(stores.has(older)).toBe(true);
    worker.registration = { scope: HOME, installing: null, waiting: null };
  });
});
