'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { frame, fit, toPage, toPageFromPixels, mouseOn, kittyImage, statusLine, pixels, cellOf, printable, passthrough, isBase64, CHUNK } = require('../lib/frame');

const ESC = '\x1b';
const size = { cols: 80, rows: 24 }; // the cells a picture is drawn in
const cell = { width: 9, height: 24 };

test('a small frame is one Kitty chunk, at the second row, in the cells under the status line', () => {
  const bytes = frame('QUJD', size, false);
  assert.equal(bytes, `${ESC}[2;1H${ESC}_Ga=T,f=100,q=2,C=1,i=1,c=80,r=24,m=0;QUJD${ESC}\\`);
});

test('a large frame is cut into chunks of 4096: the first names the picture, the last ends it', () => {
  const data = 'A'.repeat(CHUNK * 2 + 8);
  const chunks = kittyImage(data, 80, 24);
  assert.equal(chunks.length, 3);
  assert.match(chunks[0], /^\x1b_Ga=T,f=100,q=2,C=1,i=1,c=80,r=24,m=1;A{4096}\x1b\\$/);
  assert.match(chunks[1], /^\x1b_Gm=1;A{4096}\x1b\\$/);
  assert.match(chunks[2], /^\x1b_Gm=0;A{8}\x1b\\$/);
  assert.equal(chunks.map((c) => c.replace(/^\x1b_G[^;]*;/, '').replace(/\x1b\\$/, '')).join(''), data);
});

test('inside tmux every chunk travels in its own passthrough, each ESC doubled', () => {
  const bytes = frame('A'.repeat(CHUNK + 1), size, true);
  const wrapped = bytes.split(`${ESC}Ptmux;`).slice(1);
  assert.equal(wrapped.length, 2);
  for (const part of wrapped) {
    assert.ok(part.startsWith(`${ESC}${ESC}_G`));
    assert.ok(part.endsWith(`${ESC}${ESC}\\${ESC}\\`));
  }
  assert.equal(passthrough(`${ESC}_Gm=0;QQ==${ESC}\\`), `${ESC}Ptmux;${ESC}${ESC}_Gm=0;QQ==${ESC}${ESC}\\${ESC}\\`);
});

test('a frame that is not base64 draws nothing: it could end the escape and write its own', () => {
  for (const bad of ['', `QUJD${ESC}\\${ESC}[2J`, 'QUJD\x07', 'QU JD', 'QUJD\n', undefined, 42]) {
    assert.equal(isBase64(bad), false);
    assert.equal(frame(bad, size, true), '');
  }
  assert.equal(isBase64('QUJDRA=='), true);
});

test('a page cannot put control characters in the status line', () => {
  const line = statusLine({ title: `evil${ESC}[2J\x07‮title\n`, url: `http://x/${ESC}]0;pwn\x07` }, '5 fps', 60);
  const text = line.replace(`${ESC}[1;1H${ESC}[7m`, '').replace(`${ESC}[0m`, '');
  assert.equal(/[\x00-\x1f\x7f-\x9f‮]/.test(text), false);
  assert.match(text, /evil \[2J title/);
  assert.equal([...text].length, 60);
});

test('the status line fits the pane and keeps what matters on the right', () => {
  const line = statusLine({ title: 'A very long title '.repeat(10), url: 'https://example.com/' }, 'still', 60);
  const text = line.replace(`${ESC}[1;1H${ESC}[7m`, '').replace(`${ESC}[0m`, '');
  assert.equal([...text].length, 60);
  assert.ok(text.endsWith(' still  read-only  i interacts  q quits '));
  assert.equal(printable('  a\tb c  '), 'a b c');
});

test('the status line says which mode it is in, and how to leave it', () => {
  const plain = (line) => line.replace(/\x1b\[[0-9;]*[Hm]/g, '');
  assert.ok(plain(statusLine({ title: 'T', url: 'u' }, '5 fps', 80, false)).endsWith(' 5 fps  read-only  i interacts  q quits '));
  assert.ok(plain(statusLine({ title: 'T', url: 'u' }, '5 fps', 80, true)).endsWith(' 5 fps  INTERACTIVE  ctrl+] stops '));
});

test('Chrome is asked for as many pixels as the pane has', () => {
  assert.deepEqual(pixels({ cols: 100, rows: 31 }, cell), { maxWidth: 900, maxHeight: 720 });
  assert.deepEqual(pixels({ cols: 2, rows: 1 }, cell), { maxWidth: 160, maxHeight: 120 });
});

test('the cell setting is a width and a height in pixels', () => {
  assert.deepEqual(cellOf('9x24'), { width: 9, height: 24 });
  assert.deepEqual(cellOf(' 8.5 x 17 '), { width: 8.5, height: 17 });
  for (const bad of ['', '9', 'x24', '0x24', '9x0', '9x999', 'axb', undefined]) assert.equal(cellOf(bad), null);
});

test('a wide page in a tall pane gets the full width and only the rows it covers', () => {
  // 69 columns of 9 px are 621 px. A 1280x713 page is then 345.9 px tall: 15 rows of 24.
  const box = fit({ cols: 69, rows: 28 }, 1280 / 713, cell);
  assert.equal(box.cols, 69);
  assert.equal(box.rows, 15);
  assert.equal(Math.round(box.width), 621);
  assert.equal(Math.round(box.height), 346);
  assert.equal(box.left, 0);
  assert.equal(Math.round(box.top), 7); // (360 - 346) / 2: the terminal centres it
});

test('a tall page in a wide pane gets the full height and only the columns it covers', () => {
  const box = fit({ cols: 200, rows: 21 }, 400 / 800, cell);
  assert.equal(box.rows, 20);
  assert.equal(box.cols, 27); // 480 px tall, so 240 px wide: 26.7 columns
  assert.equal(Math.round(box.height), 480);
  assert.equal(Math.round(box.left), 2); // (243 - 240) / 2
  assert.equal(box.top, 0);
});

test('the picture never takes the status line or more cells than the pane has', () => {
  for (const aspect of [0.2, 1, 1.6, 5]) {
    for (const size of [{ cols: 1, rows: 1 }, { cols: 3, rows: 2 }, { cols: 69, rows: 28 }, { cols: 300, rows: 90 }]) {
      const box = fit(size, aspect, cell);
      assert.ok(box.cols >= 1 && box.cols <= size.cols);
      assert.ok(box.rows >= 1 && box.rows <= Math.max(1, size.rows - 1));
      assert.ok(box.width <= box.cols * cell.width + 1e-6 && box.height <= box.rows * cell.height + 1e-6);
      assert.ok(Math.abs(box.width / box.height - aspect) < 1e-6);
    }
  }
});

test('a click on a cell is the point of the page under its middle', () => {
  const page = { width: 1280, height: 713 };
  const box = fit({ cols: 69, rows: 28 }, page.width / page.height, cell);
  // Column 33 of 69, on the picture's fourth row (the pane's fifth).
  const point = toPage(33, 5, box, cell, page);
  assert.equal(Math.round(point.x), Math.round(((32.5 * 9) / 621) * 1280));
  assert.equal(Math.round(point.y), Math.round(((3.5 * 24 - box.top) / box.height) * 713));
  // The corners of the picture are the corners of the page, within a cell.
  const first = toPage(1, 2, box, cell, page);
  const last = toPage(69, 16, box, cell, page);
  assert.ok(first.x < 1280 / 69 && first.y < 713 / 14);
  assert.ok(last.x > 1280 - 1280 / 69 && last.y > 713 - 713 / 14);
});

test('a click on the status line, or beside the picture, is nowhere on the page', () => {
  const page = { width: 400, height: 800 };
  const box = fit({ cols: 200, rows: 21 }, 0.5, cell);
  assert.equal(toPage(10, 1, box, cell, page), null); // the status line
  assert.equal(toPage(100, 5, box, cell, page), null); // right of a narrow picture
  assert.equal(toPage(10, 30, box, cell, page), null); // under it
  assert.notEqual(toPage(10, 5, box, cell, page), null);
});

test('a click reported in pixels is that pixel of the page', () => {
  const page = { width: 1280, height: 713 };
  const box = fit({ cols: 69, rows: 28 }, page.width / page.height, cell);
  // The picture starts one row down (24 px) and box.top lower. Pixels count from 1.
  const corner = toPageFromPixels(1, 24 + Math.ceil(box.top) + 1, box, cell, page);
  assert.ok(corner.x < 2 && corner.y < 4);
  const middle = toPageFromPixels(311, 24 + box.top + box.height / 2 + 0.5, box, cell, page);
  assert.equal(Math.round(middle.x), Math.round((310.5 / 621) * 1280));
  assert.equal(Math.round(middle.y), Math.round(713 / 2));
  // One screen pixel is about two page pixels here: far finer than a cell.
  const next = toPageFromPixels(312, 24 + box.top + box.height / 2 + 0.5, box, cell, page);
  assert.ok(next.x - middle.x > 2 && next.x - middle.x < 2.1);
});

test('a pixel on the status line or off the picture is nowhere on the page', () => {
  const page = { width: 1280, height: 713 };
  const box = fit({ cols: 69, rows: 28 }, page.width / page.height, cell);
  assert.equal(toPageFromPixels(300, 10, box, cell, page), null); // the status line
  assert.equal(toPageFromPixels(300, 24 + box.top + box.height + 5, box, cell, page), null); // under it
  assert.equal(toPageFromPixels(700, 100, box, cell, page), null); // right of it
});

test('with pixels it asks for every move and for SGR-Pixels, without them for clicks and drags', () => {
  assert.equal(mouseOn(true), '\x1b[?1003h\x1b[?1006h\x1b[?1016h\x1b[?2004h');
  assert.equal(mouseOn(false), '\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?2004h');
});
