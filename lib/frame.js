'use strict';
// What goes to the terminal: a frame as a Kitty graphics image, and the
// status line. Everything here is pure, so the tests read the bytes.

const ESC = '\x1b';

// A frame from Chrome is base64. It goes inside an escape sequence, so
// anything else in it could end the sequence and write its own.
function isBase64(text) {
  return typeof text === 'string' && text.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text);
}

// The Kitty graphics protocol sends a picture in chunks of at most 4096
// base64 characters: the first one says what the picture is, the last one
// says it is over (m=0).
const CHUNK = 4096;
const IMAGE_ID = 1;
function kittyImage(base64, cols, rows) {
  // a=T: transmit and show. f=100: a whole image file. q=2: no reply.
  // C=1: the cursor stays. c, r: the cells it is drawn in.
  const keys = `a=T,f=100,q=2,C=1,i=${IMAGE_ID},c=${cols},r=${rows}`;
  const chunks = [];
  for (let at = 0; at < base64.length; at += CHUNK) {
    const more = at + CHUNK < base64.length ? 1 : 0;
    chunks.push(`${ESC}_G${at === 0 ? `${keys},` : ''}m=${more};${base64.slice(at, at + CHUNK)}${ESC}\\`);
  }
  return chunks;
}

// Inside tmux an escape for the terminal behind it travels in a passthrough
// string: every ESC doubled, between `ESC P tmux;` and `ESC \`.
function passthrough(sequence) {
  return `${ESC}Ptmux;${sequence.split(ESC).join(ESC + ESC)}${ESC}\\`;
}

// One frame, drawn from the second row down, in the cells `fit` chose. The
// first row is the status line. A picture anchored at a cell replaces the one
// already there, so frames do not pile up.
function frame(base64, box, inTmux) {
  if (!isBase64(base64)) return '';
  const chunks = kittyImage(base64, box.cols, box.rows);
  return `${ESC}[2;1H${chunks.map((chunk) => (inTmux ? passthrough(chunk) : chunk)).join('')}`;
}

// Where the picture is. The terminal keeps a picture's proportions inside
// its cells, so the cells are chosen to hug it: as wide or as tall as the
// pane allows, and no more rows or columns than the picture covers. What is
// left over inside those cells (less than a cell) is split on both sides,
// and `left`, `top`, `width` and `height` say where the picture ends up, in
// the pane's pixels from the corner of its first cell.
function fit(size, aspect, cell) {
  const maxCols = Math.max(1, size.cols);
  const maxRows = Math.max(1, size.rows - 1);
  const within = (boxWidth, boxHeight) =>
    boxWidth / boxHeight <= aspect ? { width: boxWidth, height: boxWidth / aspect } : { width: boxHeight * aspect, height: boxHeight };
  const most = within(maxCols * cell.width, maxRows * cell.height);
  const cols = Math.min(maxCols, Math.max(1, Math.ceil(most.width / cell.width - 1e-9)));
  const rows = Math.min(maxRows, Math.max(1, Math.ceil(most.height / cell.height - 1e-9)));
  const drawn = within(cols * cell.width, rows * cell.height);
  return { cols, rows, ...drawn, left: (cols * cell.width - drawn.width) / 2, top: (rows * cell.height - drawn.height) / 2 };
}

// The point of the page under the middle of a cell (column and row from 1,
// as the terminal reports a click), or null when the cell is not on the
// picture.
function toPage(col, row, box, cell, page) {
  const x = ((col - 0.5) * cell.width - box.left) / box.width;
  const y = ((row - 1.5) * cell.height - box.top) / box.height;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  return { x: x * page.width, y: y * page.height };
}

// A page's title and address are the page's to choose: only printable
// characters reach the terminal. Control characters, line separators and
// the characters that turn the reading direction become a space.
function hidden(code) {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}
function printable(text) {
  let out = '';
  for (const char of String(text ?? '')) out += hidden(char.codePointAt(0)) ? ' ' : char;
  return out.replace(/\s+/g, ' ').trim();
}

function clip(text, width) {
  const chars = [...text];
  if (chars.length <= width) return text;
  return width <= 1 ? chars.slice(0, width).join('') : `${chars.slice(0, width - 1).join('')}…`;
}

// The status line: what is shown on the left, how it is going on the right.
function statusLine(target, note, cols, interactive = false) {
  const right = interactive ? ` ${note}  INTERACTIVE  ctrl+] stops ` : ` ${note}  read-only  i interacts  q quits `;
  const title = printable(target.title) || '(no title)';
  const left = ` ${title}  ${printable(target.url)}`;
  const room = Math.max(0, cols - [...right].length);
  const shown = clip(left, room);
  const pad = ' '.repeat(Math.max(0, room - [...shown].length));
  return `${ESC}[1;1H${ESC}[${interactive ? '7;1' : '7'}m${clip(shown + pad + right, cols)}${ESC}[0m`;
}

// The same for a pointer reported in pixels (SGR-Pixels): `x` and `y` count
// the pane's pixels from 1, from the corner of its first cell, so the picture
// starts one row down.
function toPageFromPixels(x, y, box, cell, page) {
  const fx = (x - 0.5 - box.left) / box.width;
  const fy = (y - 0.5 - cell.height - box.top) / box.height;
  if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return null;
  return { x: fx * page.width, y: fy * page.height };
}

// How big a picture to ask Chrome for: as many pixels as the pane has, so no
// frame is larger than what can be shown.
function pixels(size, cell) {
  return {
    maxWidth: Math.max(160, Math.round(size.cols * cell.width)),
    maxHeight: Math.max(120, Math.round(Math.max(1, size.rows - 1) * cell.height)),
  };
}

// A cell's size in pixels, from the `cell` setting ("9x24"). The terminal
// does not say, and tmux answers with a number of its own.
const DEFAULT_CELL = { width: 9, height: 24 };
function cellOf(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*$/i.exec(String(text ?? ''));
  if (!m) return null;
  const cell = { width: Number(m[1]), height: Number(m[2]) };
  return cell.width >= 1 && cell.height >= 1 && cell.width <= 200 && cell.height <= 200 ? cell : null;
}

// While interactive the terminal reports clicks, drags and the wheel (SGR
// mouse mode), and marks a paste. With `pixels` it is asked for every move
// too, and for positions in pixels (SGR-Pixels): a tmuxy that says how big a
// cell is has both.
const mouseOn = (pixels) =>
  pixels ? `${ESC}[?1003h${ESC}[?1006h${ESC}[?1016h${ESC}[?2004h` : `${ESC}[?1000h${ESC}[?1002h${ESC}[?1006h${ESC}[?2004h`;
const MOUSE_OFF = `${ESC}[?2004l${ESC}[?1016l${ESC}[?1006l${ESC}[?1003l${ESC}[?1002l${ESC}[?1000l`;

const ENTER = `${ESC}[?1049h${ESC}[?25l${ESC}[2J`;
const LEAVE = `${MOUSE_OFF}${ESC}[2J${ESC}[?25h${ESC}[?1049l`;
const CLEAR = `${ESC}[2J`;

module.exports = {
  frame,
  fit,
  toPage,
  toPageFromPixels,
  kittyImage,
  statusLine,
  pixels,
  cellOf,
  printable,
  clip,
  isBase64,
  passthrough,
  CHUNK,
  DEFAULT_CELL,
  ENTER,
  LEAVE,
  CLEAR,
  mouseOn,
  MOUSE_OFF,
};
