import type { ChildProcess } from 'node:child_process';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as createProxy, get } from 'node:http';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const builds = fileURLToPath(new URL('dist-test/', import.meta.url));
export type Build = 'one' | 'next' | 'altered' | 'missing' | 'policy' | 'off';

export interface Served {
  readonly method: string;
  readonly path: string;
  readonly status: number;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '0.0.0.0', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Every file of a build, as deploy/ wrote it down, with its SHA-256 in hex. */
export function filesOf(build: Build): Map<string, string> {
  const lines = readFileSync(`${builds}${build}/manifest.txt`, 'utf8').trim().split('\n');
  return new Map(lines.map((line) => line.split('  ').reverse() as [string, string]));
}
export const fileNamed = (build: Build, pattern: RegExp): string => {
  const name = [...filesOf(build).keys()].find((file) => pattern.test(file));
  if (!name) throw new Error(`${build} has no file like ${String(pattern)}`);
  return name;
};

/** One address, and the real server behind it: now this build, now that, now none. */
export class Site {
  readonly served: Served[] = [];
  private child: ChildProcess | null = null;
  private line: { close(): unknown; closeAllConnections(): void } | null = null;
  private constructor(readonly port: number) {}

  static async start(build: Build): Promise<Site> {
    const site = new Site(await freePort());
    await site.serve(build);
    return site;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/`;
  }

  /** The same site on an address that does not count as this computer. */
  get plainUrl(): string {
    const other = Object.values(networkInterfaces())
      .flat()
      .find((at) => at?.family === 'IPv4' && !at.internal);
    if (!other) throw new Error('This machine needs a network address besides 127.0.0.1.');
    return `http://${other.address}:${this.port}/`;
  }

  /** `cut` is asked for each file, and true breaks the connection halfway through it. */
  async serve(build: Build, cut?: (path: string) => boolean): Promise<void> {
    await this.stop();
    const port = cut ? await freePort() : this.port;
    const program = `${builds}${build}/server`;
    if (!existsSync(program)) throw new Error('Run prepare.mjs and compile.sh first.');
    const args = ['-addr', `0.0.0.0:${port}`];
    if (spawnSync(program, ['-help'], { encoding: 'utf8' }).stderr.includes('-health-addr')) {
      args.push('-health-addr', `127.0.0.1:${await freePort()}`);
    }
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    this.child = child;
    await new Promise<void>((resolve, reject) => {
      let text = '';
      child.once('exit', () => {
        reject(new Error('The server did not start.'));
      });
      child.stdout.on('data', (chunk: Buffer) => {
        const lines = (text + chunk.toString()).split('\n');
        text = lines.pop()!;
        for (const line of lines) {
          const entry = JSON.parse(line) as Served & { msg: string };
          if (entry.msg === 'listening') resolve();
          else if (entry.path) this.served.push(entry);
        }
      });
    });
    if (cut) await this.badLine(port, cut);
  }

  private async badLine(port: number, cut: (path: string) => boolean): Promise<void> {
    const proxy = createProxy(({ url = '/', headers }, answer) => {
      get({ port, path: url, headers, agent: false }, (reply) => {
        answer.writeHead(reply.statusCode!, reply.headers);
        if (!cut(url)) return void reply.pipe(answer);
        reply.once('data', (part: Buffer) => {
          answer.write(part.subarray(0, part.length / 2), () => answer.destroy());
          reply.destroy();
        });
      }).on('error', () => answer.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(this.port, '0.0.0.0', resolve));
    this.line = proxy;
  }

  async stop(): Promise<void> {
    const { child } = this;
    this.line?.close();
    this.line?.closeAllConnections();
    this.line = null;
    this.child = null;
    if (!child) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
  }
}
