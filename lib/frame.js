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

// One frame, drawn from the second row down. The first row is the status line.
// A picture anchored at a cell replaces the one already there, so frames do
// not pile up.
function frame(base64, size, inTmux) {
  if (!isBase64(base64)) return '';
  const chunks = kittyImage(base64, size.cols, Math.max(1, size.rows - 1));
  return `${ESC}[2;1H${chunks.map((chunk) => (inTmux ? passthrough(chunk) : chunk)).join('')}`;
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
function statusLine(target, note, cols) {
  const right = ` ${note}  read-only  q quits `;
  const title = printable(target.title) || '(no title)';
  const left = ` ${title}  ${printable(target.url)}`;
  const room = Math.max(0, cols - [...right].length);
  const shown = clip(left, room);
  const pad = ' '.repeat(Math.max(0, room - [...shown].length));
  return `${ESC}[1;1H${ESC}[7m${clip(shown + pad + right, cols)}${ESC}[0m`;
}

// How big a picture to ask Chrome for: about as many pixels as the pane has,
// so no frame is larger than what can be shown.
const CELL_WIDTH = 10;
const CELL_HEIGHT = 20;
function pixels(size) {
  return {
    maxWidth: Math.max(160, size.cols * CELL_WIDTH),
    maxHeight: Math.max(120, Math.max(1, size.rows - 1) * CELL_HEIGHT),
  };
}

const ENTER = `${ESC}[?1049h${ESC}[?25l${ESC}[2J`;
const LEAVE = `${ESC}[2J${ESC}[?25h${ESC}[?1049l`;
const CLEAR = `${ESC}[2J`;

module.exports = { frame, kittyImage, statusLine, pixels, printable, clip, isBase64, passthrough, CHUNK, ENTER, LEAVE, CLEAR };
