// Tries to run the server out of memory and out of places, the way one hostile
// client can, and checks that a visitor still gets the page meanwhile.
//
//   node deploy/load-test.mjs <base-url> <dist-manifest.txt>
//
// Each connection asks for the largest file and never reads the answer, then
// keeps sending bytes nobody will read. Both ends of every connection then sit
// in the server's kernel buffers, which is all a client can make it hold.
// Whoever runs this checks the container afterwards: deploy/container-test.sh
// reads the kernel's count of memory kills and the peak.
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';

const CONNECTIONS = 1000;
// Several times what an uncapped receive buffer holds without being read.
const UNREAD_BYTES = 256 * 1024;
const HOLD_MS = 12_000;
const VISITOR_PATIENCE_MS = 60_000;

const [base, manifest] = process.argv.slice(2);
if (!base || !manifest) {
  console.error('usage: node deploy/load-test.mjs <base-url> <dist-manifest.txt>');
  process.exit(2);
}
const { hostname, port } = new URL(base);
const names = readFileSync(manifest, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => line.slice(line.indexOf('  ') + 2));

async function visit(path) {
  const started = Date.now();
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(VISITOR_PATIENCE_MS),
    headers: { connection: 'close' },
  });
  const body = Buffer.from(await response.arrayBuffer());
  return { status: response.status, body, ms: Date.now() - started };
}

let largest = { name: '', size: -1 };
for (const name of names) {
  const response = await fetch(new URL(name, `${base}/`), { method: 'HEAD' });
  const size = Number(response.headers.get('content-length'));
  if (size > largest.size) largest = { name, size };
}
const page = await visit('/');
if (page.status !== 200) throw new Error(`before the test, / answered ${page.status}`);

const junk = Buffer.alloc(64 * 1024, 0x78);
let open = 0;
let dropped = 0;
let stopping = false;
const sockets = new Set();

function attack() {
  const socket = connect({ host: hostname, port: Number(port) });
  sockets.add(socket);
  // Never read: no 'data' listener, and the stream is told to stay still.
  socket.pause();
  socket.on('connect', () => {
    open++;
    socket.write(`GET /${largest.name} HTTP/1.1\r\nHost: load\r\n\r\n`);
    for (let sent = 0; sent < UNREAD_BYTES; sent += junk.length) socket.write(junk);
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    sockets.delete(socket);
    dropped++;
    // A real attacker comes straight back.
    if (!stopping) setTimeout(attack, 100);
  });
}
for (let i = 0; i < CONNECTIONS; i++) attack();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
await sleep(2000);
console.log(`${open} connections opened, each asking for ${largest.name} (${largest.size} bytes)`);

const visits = [];
const end = Date.now() + HOLD_MS;
let failed = false;
do {
  try {
    const { status, body, ms } = await visit('/');
    visits.push(ms);
    if (status !== 200 || !body.equals(page.body)) {
      failed = true;
      console.log(`FAIL a visitor got ${status} and ${body.length} bytes`);
    }
  } catch (error) {
    failed = true;
    console.log(`FAIL a visitor got no page in ${VISITOR_PATIENCE_MS / 1000} s: ${error}`);
  }
  await sleep(500);
} while (Date.now() < end);

stopping = true;
for (const socket of sockets) socket.destroy();
console.log(
  `${visits.length} visits during the attack, slowest ${Math.max(...visits)} ms; ` +
    `${dropped} hostile connections were dropped and came back`,
);
if (failed || visits.length === 0) process.exit(1);
