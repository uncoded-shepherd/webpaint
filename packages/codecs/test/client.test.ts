import { describe, expect, it, vi } from 'vitest';
import type { Reply, Request } from '../src/worker/wire.ts';
import { createCodecClient } from '../src/worker/client.ts';
import { pack, unpack } from '../src/worker/wire.ts';
import { Bitmap } from '@app/engine';

// The real worker runs in the browser tests. Here a stand-in shows what happens
// around it: the queue, the deadline and a worker that dies.

type Behaviour = (request: Request, worker: FakeWorker) => void;

class FakeWorker {
  onmessage: ((event: { data: Reply }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  private readonly behave: Behaviour;

  constructor(behave: Behaviour) {
    this.behave = behave;
  }

  postMessage(request: Request): void {
    this.behave(request, this);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(id: number, value: unknown): void {
    this.onmessage?.({ data: { id, value } as Reply });
  }
}

const answer: Behaviour = ({ id, call }, worker) => {
  queueMicrotask(() => worker.reply(id, call));
};
const hang: Behaviour = () => undefined;

function setUp(...behaviours: Behaviour[]) {
  const workers: FakeWorker[] = [];
  const client = createCodecClient({
    deadlineMs: 1000,
    startWorker: () => {
      const worker = new FakeWorker(behaviours[workers.length] ?? answer);
      workers.push(worker);
      return worker as unknown as Worker;
    },
  });
  return { client, workers };
}

describe('codec client', () => {
  it('starts no worker before the first call, and then keeps one', async () => {
    const { client, workers } = setUp();
    expect(workers).toHaveLength(0);
    expect(await client.probeCapabilities([])).toBe('probeCapabilities');
    expect(await client.openPdf([new Uint8Array(1)])).toBe('openPdf');
    expect(workers).toHaveLength(1);
  });

  it('kills a worker at the deadline and gives the next call a new one', async () => {
    vi.useFakeTimers();
    try {
      const { client, workers } = setUp(hang);
      const stuck = client.probeCapabilities([]).catch((error: unknown) => error);
      const next = client.probeCapabilities([]);
      await vi.advanceTimersByTimeAsync(999);
      expect(workers[0]!.terminated).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await stuck).toMatchObject({ code: 'unreadable' });
      expect(workers[0]!.terminated).toBe(true);
      expect(await next).toBe('probeCapabilities');
      expect(workers).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends a call earlier when the worker says so, in its words, and only that call', async () => {
    vi.useFakeTimers();
    try {
      const drawing: Behaviour = ({ id }, worker) => {
        worker.onmessage?.({ data: { id: id - 1, within: 1, message: 'of an older call' } });
        worker.onmessage?.({ data: { id, within: 300, message: 'Takes too long.' } });
      };
      const { client, workers } = setUp(drawing, ({ id, call }, worker) => {
        setTimeout(() => {
          worker.reply(id, call);
        }, 900);
      });
      const stuck = client.openPdf([new Uint8Array(1)]).catch((error: unknown) => error);
      const next = client.probeCapabilities([]);
      await vi.advanceTimersByTimeAsync(299);
      expect(workers[0]!.terminated).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await stuck).toMatchObject({ code: 'unreadable', message: 'Takes too long.' });
      expect(workers[0]!.terminated).toBe(true);
      await vi.advanceTimersByTimeAsync(900);
      expect(await next).toBe('probeCapabilities');
    } finally {
      vi.useRealTimers();
    }
  });

  it('survives a worker that dies', async () => {
    const { client, workers } = setUp((_, worker) => {
      queueMicrotask(() => worker.onerror?.());
    });
    await expect(client.probeCapabilities([])).rejects.toMatchObject({ code: 'unreadable' });
    expect(workers[0]!.terminated).toBe(true);
    expect(await client.probeCapabilities([])).toBe('probeCapabilities');
  });

  it('an answer that comes after giving up is not taken for the next one', async () => {
    const late: { worker?: FakeWorker; id?: number } = {};
    const { client } = setUp(({ id }, worker) => Object.assign(late, { worker, id }));
    const stop = new AbortController();
    const first = client.probeCapabilities([], { signal: stop.signal });
    const second = client.openPdf([new Uint8Array(1)]);
    stop.abort();
    late.worker!.reply(late.id!, 'late');
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(await second).toBe('openPdf');
  });

  it('dispose ends the running call and the waiting ones', async () => {
    const { client, workers } = setUp(hang);
    const calls = [client.probeCapabilities([]), client.probeCapabilities([])];
    client.dispose();
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: 'unreadable' });
    expect(workers.map((worker) => worker.terminated)).toEqual([true]);
  });
});

describe('the wire', () => {
  it('gives a bitmap that is in an answer twice away once, and both come back', () => {
    const bitmap = new Bitmap(2, 3);
    const transfer: Transferable[] = [];
    const packed = pack({ canvas: bitmap, pages: [{ canvas: bitmap }] }, transfer);
    expect(transfer).toEqual([bitmap.words.buffer]);
    const back = unpack(packed) as { canvas: Bitmap; pages: { canvas: Bitmap }[] };
    expect(back.canvas.width).toBe(2);
    expect(back.pages[0]!.canvas.height).toBe(3);
  });
});
