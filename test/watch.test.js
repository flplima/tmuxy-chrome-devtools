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
    pixelMouse: options.pixelMouse,
    cell: options.cell,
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
    { id: 1, method: 'Page.startScreencast', params: { format: 'jpeg', quality: 60, maxWidth: 900, maxHeight: 720 } },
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
    ['Page.startScreencast', 360],
  ]);
});

test('the status line follows the page as it navigates', async () => {
  const { watcher, out } = await start({ size: { cols: 120, rows: 25 } });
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

// --- the interactive mode ---

const inputs = (socket) => socket.sent.filter((m) => m.method.startsWith('Input.'));

async function drawn(options) {
  const all = await start({ size: { cols: 69, rows: 28 }, ...options });
  all.socket.frame(1);
  all.clock.advance(0);
  return all;
}

test('it starts read-only: a key or a click sent to it goes nowhere', async () => {
  const { watcher, socket } = await drawn();
  assert.equal(watcher.interactive(), false);
  watcher.input({ type: 'char', text: 'a', modifiers: 0 });
  watcher.input({ type: 'mouse', button: 'left', col: 33, row: 5, release: false, motion: false, modifiers: 0 });
  watcher.input({ type: 'paste', text: 'rm -rf' });
  assert.deepEqual(inputs(socket), []);
});

test('interactive, a click lands on the page where the cell is', async () => {
  const { watcher, socket } = await drawn();
  watcher.setInteractive(true);
  watcher.input({ type: 'mouse', button: 'left', col: 33, row: 5, release: false, motion: false, modifiers: 0 });
  watcher.input({ type: 'mouse', button: 'left', col: 33, row: 5, release: true, motion: false, modifiers: 0 });
  const sent = inputs(socket).map((m) => [m.params.type, m.params.x, m.params.y, m.params.clickCount]);
  // Column 33 of 69 is 603 of 1280; the middle of the picture's fourth row is 159 of 713.
  assert.deepEqual(sent, [
    ['mouseMoved', 603, 159, undefined],
    ['mousePressed', 603, 159, 1],
    ['mouseReleased', 603, 159, 1],
  ]);
});

test('two presses on one cell within half a second are a double click', async () => {
  const { watcher, socket, clock } = await drawn();
  watcher.setInteractive(true);
  const press = { type: 'mouse', button: 'left', col: 10, row: 5, release: false, motion: false, modifiers: 0 };
  watcher.input(press);
  clock.advance(200);
  watcher.input(press);
  clock.advance(900);
  watcher.input(press);
  watcher.input({ ...press, col: 11 });
  assert.deepEqual(inputs(socket).filter((m) => m.params.type === 'mousePressed').map((m) => m.params.clickCount), [1, 2, 1, 1]);
});

test('a click on the status line or off the picture sends nothing', async () => {
  const { watcher, socket } = await drawn();
  watcher.setInteractive(true);
  watcher.input({ type: 'mouse', button: 'left', col: 10, row: 1, release: false, motion: false, modifiers: 0 });
  watcher.input({ type: 'mouse', button: 'left', col: 10, row: 27, release: false, motion: false, modifiers: 0 });
  watcher.input({ type: 'wheel', down: true, col: 10, row: 27, modifiers: 0 });
  assert.deepEqual(inputs(socket), []);
});

test('before the first frame there is no picture to click on', async () => {
  const { watcher, socket } = await start();
  watcher.setInteractive(true);
  watcher.input({ type: 'mouse', button: 'left', col: 10, row: 5, release: false, motion: false, modifiers: 0 });
  assert.deepEqual(inputs(socket), []);
  watcher.input({ type: 'char', text: 'a', modifiers: 0 });
  assert.equal(inputs(socket).length, 2); // a key needs no picture
});

test('interactive, keys, a paste and the wheel reach the page', async () => {
  const { watcher, socket } = await drawn();
  watcher.setInteractive(true);
  watcher.input({ type: 'char', text: 'a', modifiers: 0 });
  watcher.input({ type: 'key', key: 'Enter', modifiers: 0 });
  watcher.input({ type: 'paste', text: 'two words' });
  watcher.input({ type: 'wheel', down: true, col: 33, row: 5, modifiers: 0 });
  assert.deepEqual(
    inputs(socket).map((m) => [m.method, m.params.type || m.params.text]),
    [
      ['Input.dispatchKeyEvent', 'keyDown'],
      ['Input.dispatchKeyEvent', 'keyUp'],
      ['Input.dispatchKeyEvent', 'keyDown'],
      ['Input.dispatchKeyEvent', 'keyUp'],
      ['Input.insertText', 'two words'],
      ['Input.dispatchMouseEvent', 'mouseWheel'],
    ],
  );
});

test('back to read-only, input stops again', async () => {
  const { watcher, socket } = await drawn();
  watcher.setInteractive(true);
  watcher.input({ type: 'char', text: 'a', modifiers: 0 });
  const before = inputs(socket).length;
  watcher.setInteractive(false);
  watcher.input({ type: 'char', text: 'b', modifiers: 0 });
  watcher.input({ type: 'mouse', button: 'left', col: 33, row: 5, release: false, motion: false, modifiers: 0 });
  assert.equal(inputs(socket).length, before);
});

test('interactive or not, it never sends anything but the screencast and input methods', async () => {
  const { watcher, socket, clock } = await drawn();
  watcher.setInteractive(true);
  for (const event of [
    { type: 'char', text: 'x', modifiers: 2 },
    { type: 'key', key: 'Tab', modifiers: 8 },
    { type: 'paste', text: 'Page.navigate' },
    { type: 'mouse', button: 'right', col: 5, row: 5, release: false, motion: false, modifiers: 0 },
    { type: 'mouse', button: 'left', col: 6, row: 5, release: false, motion: true, modifiers: 0 },
    { type: 'wheel', down: false, col: 5, row: 5, modifiers: 0 },
    { type: 'nonsense' },
  ]) watcher.input(event);
  watcher.resize();
  socket.frame(2);
  clock.advance(1000);
  const allowed = new Set([
    'Page.startScreencast', 'Page.screencastFrameAck', 'Page.stopScreencast',
    'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText',
  ]);
  for (const method of socket.methods()) assert.ok(allowed.has(method), method);
});

test('a picture that gets smaller clears what the larger one left', async () => {
  const { socket, clock, out } = await drawn();
  socket.frame(2, 'QUJD', { deviceWidth: 400, deviceHeight: 800 });
  clock.advance(1000);
  assert.ok(out.writes.at(-1).startsWith('\x1b[2J'));
  assert.match(out.writes.at(-1), /c=\d+,r=27,/);
});

test('with the mouse in pixels a click lands on the pixel, and a move with no button is a hover', async () => {
  const { watcher, socket } = await drawn({ pixelMouse: true });
  watcher.setInteractive(true);
  // 311 px across a 621 px picture; 24 px of status line, 7 of margin, then half the picture.
  watcher.input({ type: 'mouse', button: 'none', col: 311, row: 204, release: false, motion: true, modifiers: 0 });
  watcher.input({ type: 'mouse', button: 'left', col: 311, row: 204, release: false, motion: false, modifiers: 0 });
  const sent = inputs(socket).map((m) => [m.params.type, m.params.x, m.params.y, m.params.buttons]);
  assert.deepEqual(sent, [
    ['mouseMoved', 640, 355, 0],
    ['mouseMoved', 640, 355, 0],
    ['mousePressed', 640, 355, 1],
  ]);
});

test('a new cell size refits the picture and asks for frames of that size', async () => {
  const { watcher, socket, out } = await drawn();
  watcher.setCell({ width: 9, height: 24 }); // the same one: nothing happens
  assert.equal(socket.methods().filter((m) => m === 'Page.stopScreencast').length, 0);
  watcher.setCell({ width: 10, height: 20 });
  assert.ok(out.writes.at(-1).startsWith('\x1b[2J'));
  assert.deepEqual(socket.sent.at(-1).params, { format: 'jpeg', quality: 60, maxWidth: 690, maxHeight: 540 });
});
