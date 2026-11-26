'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { frame, kittyImage, statusLine, pixels, printable, passthrough, isBase64, CHUNK } = require('../lib/frame');

const ESC = '\x1b';
const size = { cols: 80, rows: 25 };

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
  const line = statusLine({ title: 'A very long title '.repeat(10), url: 'https://example.com/' }, 'still', 40);
  const text = line.replace(`${ESC}[1;1H${ESC}[7m`, '').replace(`${ESC}[0m`, '');
  assert.equal([...text].length, 40);
  assert.ok(text.endsWith(' still  read-only  q quits '));
  assert.equal(printable('  a\tb c  '), 'a b c');
});

test('Chrome is asked for about as many pixels as the pane has', () => {
  assert.deepEqual(pixels({ cols: 100, rows: 31 }), { maxWidth: 1000, maxHeight: 600 });
  assert.deepEqual(pixels({ cols: 2, rows: 1 }), { maxWidth: 160, maxHeight: 120 });
});
