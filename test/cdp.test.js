'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { CdpError, READ_ONLY, INPUT, endpointOf, listPages, pickPage, openPage } = require('../lib/cdp');
const { fakeSocket, settle } = require('./helpers');

const TARGETS = [
  { id: 'A1', type: 'page', title: 'Docs', url: 'https://example.com/docs', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/A1' },
  { id: 'B2', type: 'page', title: 'Shop', url: 'https://shop.example/', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/B2' },
  { id: 'W3', type: 'service_worker', title: 'sw', url: 'https://example.com/sw.js', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/W3' },
  { id: 'N4', type: 'page', title: 'no socket', url: 'https://x/' },
];

function serve(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      handler(req, res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, endpoint: `http://127.0.0.1:${server.address().port}` }));
  });
}
const json = (value) => (req, res) => res.end(JSON.stringify(value));

test('an endpoint can be a port, a host:port, or the http or ws address Chrome prints', () => {
  assert.equal(endpointOf('9222'), 'http://127.0.0.1:9222');
  assert.equal(endpointOf('localhost:9333'), 'http://localhost:9333');
  assert.equal(endpointOf('http://10.0.0.5:9222/json'), 'http://10.0.0.5:9222');
  assert.equal(endpointOf('ws://127.0.0.1:38797/devtools/browser/abc'), 'http://127.0.0.1:38797');
  assert.equal(endpointOf('wss://chrome.example/devtools/browser/abc'), 'https://chrome.example');
  for (const bad of ['', 'file:///etc/passwd', 'http://']) assert.throws(() => endpointOf(bad), CdpError);
});

test('the pages are the targets a person can look at, read with one GET', async () => {
  const { server, requests, endpoint } = await serve(json(TARGETS));
  try {
    const pages = await listPages(endpoint);
    assert.deepEqual(pages.map((p) => p.id), ['A1', 'B2']);
    assert.deepEqual(requests, ['GET /json/list']);
  } finally {
    server.close();
  }
});

test('a title comes back as the page wrote it, not as Chrome escaped it', async () => {
  const { server, endpoint } = await serve(json([{ ...TARGETS[0], title: 'Q&amp;A: &quot;why&quot; &lt;b&gt; it&#39;s &amp;lt;' }]));
  try {
    assert.equal((await listPages(endpoint))[0].title, 'Q&A: "why" <b> it\'s &lt;');
  } finally {
    server.close();
  }
});

test('no Chrome, an error page and a body that is no list each say what is wrong', async () => {
  await assert.rejects(listPages('http://127.0.0.1:9'), /no Chrome answers at http:\/\/127\.0\.0\.1:9/);
  for (const [handler, pattern] of [
    [(req, res) => ((res.statusCode = 500), res.end('nope')), /answered 500/],
    [(req, res) => res.end('<html>'), /did not answer with a list of pages/],
    [json({ not: 'a list' }), /did not answer with a list of pages/],
  ]) {
    const { server, endpoint } = await serve(handler);
    try {
      await assert.rejects(listPages(endpoint), pattern);
    } finally {
      server.close();
    }
  }
});

test('a word picks the page it names, and only when it names one', () => {
  const pages = TARGETS.slice(0, 2).map((t) => ({ id: t.id, title: t.title, url: t.url }));
  assert.equal(pickPage(pages, 'B2').id, 'B2');
  assert.equal(pickPage(pages, 'shop').id, 'B2');
  assert.equal(pickPage(pages, 'DOCS').id, 'A1');
  assert.equal(pickPage(pages, 'example'), null);
  assert.equal(pickPage(pages, 'nothing'), null);
  assert.equal(pickPage(pages, ''), null);
  assert.equal(pickPage(pages.slice(0, 1), '').id, 'A1');
});

test('read-only, the socket refuses every method that could change a page', async () => {
  assert.deepEqual([...READ_ONLY].sort(), ['Page.screencastFrameAck', 'Page.startScreencast', 'Page.stopScreencast']);
  const { FakeWebSocket, sockets } = fakeSocket();
  const connection = openPage({ socket: 'ws://x/devtools/page/A1' }, { WebSocket: FakeWebSocket, onFrame() {}, onClose() {} });
  await settle();
  // The only methods the code names itself are the three of the screencast.
  const source = require('node:fs').readFileSync(path.join(__dirname, '../lib/cdp.js'), 'utf8');
  const sent = [...source.matchAll(/send\('([A-Za-z.]+)'/g)].map((m) => m[1]);
  assert.deepEqual(sent.sort(), [...READ_ONLY].sort());
  for (const method of [...INPUT, 'Page.navigate', 'Runtime.evaluate', 'Network.getAllCookies']) {
    assert.throws(() => connection.input(method, {}), CdpError, method);
  }
  assert.equal(sockets[0].sent.length, 0);
});

test('with input allowed, the socket takes a click, a key and text, and still nothing else', async () => {
  assert.deepEqual([...INPUT].sort(), ['Input.dispatchKeyEvent', 'Input.dispatchMouseEvent', 'Input.insertText']);
  const { FakeWebSocket, sockets } = fakeSocket();
  const connection = openPage({ socket: 'ws://x/devtools/page/A1' }, { WebSocket: FakeWebSocket, onFrame() {}, onClose() {} });
  await settle();
  connection.allowInput(true);
  for (const method of INPUT) connection.input(method, {});
  for (const method of ['Page.navigate', 'Runtime.evaluate', 'Network.getAllCookies', 'Input.setIgnoreInputEvents', 'Browser.close']) {
    assert.throws(() => connection.input(method, {}), CdpError, method);
  }
  assert.deepEqual(sockets[0].methods().sort(), [...INPUT].sort());
  connection.allowInput(false);
  assert.throws(() => connection.input('Input.insertText', { text: 'x' }), /while read-only/);
});

test('a message that is not a frame, or not JSON, is ignored', async () => {
  const { FakeWebSocket, sockets } = fakeSocket();
  const frames = [];
  openPage({ socket: 'ws://x' }, { WebSocket: FakeWebSocket, onFrame: (f) => frames.push(f), onClose() {} });
  await settle();
  sockets[0].emit('message', { data: 'not json' });
  sockets[0].emit('message', { data: JSON.stringify({ id: 1, result: {} }) });
  sockets[0].emit('message', { data: JSON.stringify({ method: 'Page.frameNavigated', params: {} }) });
  sockets[0].frame(4, 'QUJD');
  assert.deepEqual(frames.map((f) => f.sessionId), [4]);
});

const cli = (args, env = {}) =>
  new Promise((resolve) => {
    execFile(path.join(__dirname, '../bin/chrome'), args, { env: { ...process.env, TMUXY_PLUGIN_CONTEXT_JSON: '', ...env } }, (error, stdout, stderr) =>
      resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
  });

test('--list prints the pages, and --json the same as JSON', async () => {
  const { server, endpoint } = await serve(json(TARGETS));
  try {
    const plain = await cli(['--list', '--endpoint', endpoint]);
    assert.equal(plain.code, 0);
    assert.equal(plain.stdout, 'A1\tDocs\thttps://example.com/docs\nB2\tShop\thttps://shop.example/\n');
    const asJson = await cli(['--list', '--json', '--endpoint', endpoint]);
    assert.deepEqual(JSON.parse(asJson.stdout), [
      { id: 'A1', title: 'Docs', url: 'https://example.com/docs' },
      { id: 'B2', title: 'Shop', url: 'https://shop.example/' },
    ]);
  } finally {
    server.close();
  }
});

test('the endpoint comes from the setting when no flag names one', async () => {
  const { server, endpoint } = await serve(json(TARGETS.slice(0, 1)));
  try {
    const r = await cli(['--list'], { TMUXY_PLUGIN_CONTEXT_JSON: JSON.stringify({ settings: { endpoint } }) });
    assert.equal(r.stdout, 'A1\tDocs\thttps://example.com/docs\n');
  } finally {
    server.close();
  }
});

test('watching without a terminal, a bad flag and a page nobody has are refused with a reason', async () => {
  const { server, endpoint } = await serve(json(TARGETS));
  try {
    const noTty = await cli(['--endpoint', endpoint, 'shop']);
    assert.equal(noTty.code, 2);
    assert.match(noTty.stderr, /needs a terminal/);
    assert.equal(noTty.stdout, '');
    assert.equal((await cli(['--fps', '0', '--endpoint', endpoint])).code, 2);
    assert.equal((await cli(['--format', 'gif', '--endpoint', endpoint])).code, 2);
    assert.equal((await cli(['--cell', 'big', '--endpoint', endpoint])).code, 2);
    assert.equal((await cli(['--nope'])).code, 2);
  } finally {
    server.close();
  }
  const empty = await serve(json([]));
  try {
    const r = await cli(['--endpoint', empty.endpoint]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /has no page open/);
  } finally {
    empty.server.close();
  }
});

test('a page title cannot write to the terminal through --list', async () => {
  const { server, endpoint } = await serve(json([{ ...TARGETS[0], title: 'x\x1b[2J\x07y' }]));
  try {
    const r = await cli(['--list', '--endpoint', endpoint]);
    assert.equal(/[\x1b\x07]/.test(r.stdout), false);
  } finally {
    server.close();
  }
});
