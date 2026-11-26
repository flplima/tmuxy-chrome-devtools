'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { watch } = require('../lib/watch');
const { fakeSocket, fakeClock, fakeOut, settle } = require('./helpers');

const page = { id: 'P1', title: 'A page', url: 'https://example.com/', socket: 'ws://127.0.0.1:9/devtools/page/P1' };
const images = (out) => out.writes.filter((w) => w.includes('\x1b_G')).length;

async function start(options = {}) {
  const { FakeWebSocket, sockets } = fakeSocket();
  const clock = fakeClock();
  const out = fakeOut();
  const ends = [];
  const watcher = watch({
    page,
    out,
    size: () => options.size || { cols: 80, rows: 25 },
    inTmux: true,
    fps: options.fps || 5,
    quality: 60,
    format: options.format,
    onEnd: (why) => ends.push(why),
    deps: { WebSocket: FakeWebSocket, now: clock.now, setTimeout: clock.setTimeout },
  });
  await settle();
  return { watcher, socket: sockets[0], clock, out, ends };
}

test('it opens the page it was given and asks for a screencast that fits the pane', async () => {
  const { socket } = await start({ size: { cols: 100, rows: 31 } });
  assert.equal(socket.url, page.socket);
  assert.deepEqual(socket.sent, [
    { id: 1, method: 'Page.startScreencast', params: { format: 'jpeg', quality: 60, maxWidth: 1000, maxHeight: 600 } },
  ]);
});

test('a frame is drawn, and only then is Chrome told it may send the next', async () => {
  const { socket, clock, out, watcher } = await start();
  socket.frame(7);
  assert.equal(images(out), 0);
  clock.advance(0);
  assert.equal(images(out), 1);
  assert.equal(watcher.frames(), 1);
  assert.deepEqual(socket.sent.at(-1), { id: 2, method: 'Page.screencastFrameAck', params: { sessionId: 7 } });
});

test('frames that come faster than the cap wait, and the newest one is what gets drawn', async () => {
  const { socket, clock, out } = await start({ fps: 5 });
  socket.frame(1, 'AAAA');
  clock.advance(0);
  socket.frame(2, 'BBBB');
  socket.frame(3, 'CCCC');
  clock.advance(199);
  assert.equal(images(out), 1);
  clock.advance(1);
  assert.equal(images(out), 2);
  assert.ok(out.writes.at(-1).includes(';CCCC'));
  assert.equal(out.writes.some((w) => w.includes(';BBBB')), false);
  // Both the skipped frame and the drawn one are answered, so Chrome goes on.
  assert.deepEqual(socket.sent.filter((m) => m.method === 'Page.screencastFrameAck').map((m) => m.params.sessionId), [1, 2, 3]);
});

test('over a second it never draws more than the cap', async () => {
  const { socket, clock, out } = await start({ fps: 5 });
  // A frame every 10 ms, for the 999 ms after the first one is drawn.
  for (let ms = 0; ms < 1000; ms += 10) {
    socket.frame(ms);
    clock.advance(ms === 990 ? 9 : 10);
  }
  assert.equal(images(out), 5);
});

test('a page that stops changing still ends on its last frame', async () => {
  const { socket, clock, out } = await start({ fps: 2 });
  socket.frame(1, 'AAAA');
  clock.advance(0);
  socket.frame(2, 'LAST');
  clock.advance(5000);
  assert.ok(out.writes.filter((w) => w.includes('\x1b_G')).at(-1).includes(';LAST'));
});

test('everything it ever sends is one of three read-only methods', async () => {
  const { socket, clock, watcher } = await start({ format: 'png' });
  socket.frame(1);
  clock.advance(0);
  watcher.resize();
  watcher.refresh({ title: 'Other', url: 'https://example.org/' });
  socket.frame(2);
  clock.advance(1000);
  watcher.stop();
  const allowed = new Set(['Page.startScreencast', 'Page.screencastFrameAck', 'Page.stopScreencast']);
  assert.ok(socket.methods().length >= 5);
  for (const method of socket.methods()) assert.ok(allowed.has(method), method);
});

test('a resize clears the pane and asks for frames of the new size', async () => {
  let size = { cols: 80, rows: 25 };
  const { FakeWebSocket, sockets } = fakeSocket();
  const out = fakeOut();
  const watcher = watch({ page, out, size: () => size, inTmux: true, fps: 5, quality: 60, onEnd: () => {}, deps: { WebSocket: FakeWebSocket } });
  await settle();
  size = { cols: 40, rows: 13 };
  watcher.resize();
  assert.ok(out.writes.at(-1).startsWith('\x1b[2J'));
  assert.deepEqual(sockets[0].sent.slice(-2).map((m) => [m.method, m.params.maxWidth]), [
    ['Page.stopScreencast', undefined],
    ['Page.startScreencast', 400],
  ]);
});

test('the status line follows the page as it navigates', async () => {
  const { watcher, out } = await start();
  watcher.refresh({ title: 'Checkout', url: 'https://shop.example/pay' });
  assert.match(out.writes.at(-1), /Checkout {2}https:\/\/shop\.example\/pay/);
});

test('when the page closes it ends once, saying why, and draws no more', async () => {
  const { socket, clock, out, ends } = await start();
  socket.close();
  socket.frame(9);
  clock.advance(1000);
  assert.deepEqual(ends, ['the page closed']);
  assert.equal(images(out), 0);
});
