'use strict';
// Keys and the mouse, for the interactive mode: what the terminal sends is
// read into events, and an event becomes the DevTools commands that do the
// same thing in the page. All of it is pure, so the tests read both halves.

const ESC = '\x1b';

// The key that leaves the interactive mode: Ctrl+]. Every other key belongs
// to the page.
const LEAVE = '\x1d';

// DevTools' modifier bits.
const ALT = 1;
const CTRL = 2;
const SHIFT = 8;

// xterm's modifier parameter (`ESC [ 1 ; 5 A`): one more than its bits.
function xtermModifiers(param) {
  const bits = Math.max(0, Number(param || 1) - 1);
  return (bits & 1 ? SHIFT : 0) | (bits & 2 ? ALT : 0) | (bits & 4 ? CTRL : 0);
}

const NAMED = {
  Enter: { vk: 13, text: '\r' },
  Tab: { vk: 9 },
  Backspace: { vk: 8 },
  Escape: { vk: 27 },
  ArrowUp: { vk: 38 },
  ArrowDown: { vk: 40 },
  ArrowRight: { vk: 39 },
  ArrowLeft: { vk: 37 },
  Home: { vk: 36 },
  End: { vk: 35 },
  PageUp: { vk: 33 },
  PageDown: { vk: 34 },
  Insert: { vk: 45 },
  Delete: { vk: 46 },
};
const CSI_LETTER = { A: 'ArrowUp', B: 'ArrowDown', C: 'ArrowRight', D: 'ArrowLeft', H: 'Home', F: 'End' };
const CSI_TILDE = { 1: 'Home', 2: 'Insert', 3: 'Delete', 4: 'End', 5: 'PageUp', 6: 'PageDown', 7: 'Home', 8: 'End' };

const named = (key, modifiers = 0) => ({ type: 'key', key, modifiers });
const char = (text, modifiers = 0) => ({ type: 'char', text, modifiers });

// What a terminal in raw mode sent, as events.
function parse(input) {
  const events = [];
  let i = 0;
  while (i < input.length) {
    const rest = input.slice(i);
    let m;
    if (rest.startsWith(`${ESC}[200~`)) {
      // A paste, between its two marks.
      const end = input.indexOf(`${ESC}[201~`, i + 6);
      const text = end < 0 ? rest.slice(6) : input.slice(i + 6, end);
      if (text) events.push({ type: 'paste', text });
      i = end < 0 ? input.length : end + 6;
    } else if ((m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rest))) {
      events.push(mouse(Number(m[1]), Number(m[2]), Number(m[3]), m[4] === 'm'));
      i += m[0].length;
    } else if ((m = /^\x1b\[(\d*)(?:;(\d+))?([A-DHFZ~])/.exec(rest))) {
      const [, number, modifier, final] = m;
      if (final === 'Z') events.push(named('Tab', SHIFT));
      else if (final === '~' && CSI_TILDE[number]) events.push(named(CSI_TILDE[number], xtermModifiers(modifier)));
      else if (CSI_LETTER[final]) events.push(named(CSI_LETTER[final], xtermModifiers(modifier)));
      i += m[0].length;
    } else if ((m = /^\x1bO([A-DHF])/.exec(rest))) {
      events.push(named(CSI_LETTER[m[1]]));
      i += m[0].length;
    } else if ((m = /^\x1b[\[O][0-9;?<>=]*[ -/]*[@-~]/.exec(rest))) {
      // A sequence this plugin has no key for: dropped whole, never typed.
      i += m[0].length;
    } else if (rest[0] === ESC) {
      const next = rest.length > 1 ? String.fromCodePoint(rest.codePointAt(1)) : '';
      if (next && next >= ' ' && next !== '\x7f') {
        events.push(char(next, ALT));
        i += 1 + next.length;
      } else {
        events.push(named('Escape'));
        i += 1;
      }
    } else if (rest[0] === LEAVE) {
      events.push({ type: 'leave' });
      i += 1;
    } else if (rest[0] === '\r' || rest[0] === '\n') {
      events.push(named('Enter'));
      i += 1;
    } else if (rest[0] === '\t') {
      events.push(named('Tab'));
      i += 1;
    } else if (rest[0] === '\x7f' || rest[0] === '\b') {
      events.push(named('Backspace'));
      i += 1;
    } else if (rest[0] < ' ') {
      // Ctrl and a letter: 0x01 is Ctrl+A.
      const code = rest.charCodeAt(0);
      if (code >= 1 && code <= 26) events.push(char(String.fromCharCode(96 + code), CTRL));
      i += 1;
    } else {
      const text = String.fromCodePoint(rest.codePointAt(0));
      events.push(char(text));
      i += text.length;
    }
  }
  return events;
}

// An SGR mouse report. The low bits name the button, 32 is motion, 64 the wheel.
function mouse(code, col, row, release) {
  const modifiers = (code & 4 ? SHIFT : 0) | (code & 8 ? ALT : 0) | (code & 16 ? CTRL : 0);
  if (code & 64) return { type: 'wheel', down: Boolean(code & 1), col, row, modifiers };
  const button = ['left', 'middle', 'right'][code & 3] || 'none';
  return { type: 'mouse', button, col, row, release, motion: Boolean(code & 32), modifiers };
}

function keyCode(text) {
  if (/^[a-z]$/i.test(text)) return { vk: text.toUpperCase().charCodeAt(0), code: `Key${text.toUpperCase()}` };
  if (/^[0-9]$/.test(text)) return { vk: text.charCodeAt(0), code: `Digit${text}` };
  if (text === ' ') return { vk: 32, code: 'Space' };
  return { vk: 0 };
}

// A key event as DevTools commands: [method, params] pairs, a press and its
// release. A character outside ASCII is inserted as text: there is no key
// for it on the keyboard DevTools pretends to have.
function keyCommands(event) {
  if (event.type === 'paste') return [['Input.insertText', { text: event.text }]];
  if (event.type === 'key') {
    const known = NAMED[event.key];
    if (!known) return [];
    const base = { key: event.key, code: event.key, windowsVirtualKeyCode: known.vk, modifiers: event.modifiers };
    const down = known.text ? { type: 'keyDown', text: known.text, ...base } : { type: 'rawKeyDown', ...base };
    return [
      ['Input.dispatchKeyEvent', down],
      ['Input.dispatchKeyEvent', { type: 'keyUp', ...base }],
    ];
  }
  if (event.type !== 'char') return [];
  if (event.text.charCodeAt(0) > 126 || event.text.length > 1) return [['Input.insertText', { text: event.text }]];
  const { vk, code } = keyCode(event.text);
  const shift = /^[A-Z]$/.test(event.text) ? SHIFT : 0;
  const base = { key: event.text, windowsVirtualKeyCode: vk, modifiers: event.modifiers | shift, ...(code ? { code } : {}) };
  // With Ctrl or Alt held a key types nothing: it is a shortcut.
  const types = !(event.modifiers & (CTRL | ALT));
  const down = types ? { type: 'keyDown', text: event.text, unmodifiedText: event.text, ...base } : { type: 'rawKeyDown', ...base };
  return [
    ['Input.dispatchKeyEvent', down],
    ['Input.dispatchKeyEvent', { type: 'keyUp', ...base }],
  ];
}

const BUTTONS = { left: 1, right: 2, middle: 4, none: 0 };
const WHEEL_STEP = 60; // page pixels a wheel report scrolls

// A mouse event as DevTools commands. `point` is where the cell is in the
// page, or null when it is outside the picture. `clicks` is 1 for a click,
// 2 for the second press of a double click.
function mouseCommands(event, point, clicks = 1) {
  if (!point) return [];
  const at = { x: Math.round(point.x), y: Math.round(point.y), modifiers: event.modifiers };
  if (event.type === 'wheel') {
    return [['Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: event.down ? WHEEL_STEP : -WHEEL_STEP }]];
  }
  if (event.type !== 'mouse') return [];
  const held = { button: event.button, buttons: BUTTONS[event.button] };
  if (event.motion) return [['Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, ...held }]];
  if (event.release) return [['Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: event.button, buttons: 0, clickCount: clicks }]];
  return [
    // The pointer arrives before it presses, as a real one does.
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, button: 'none', buttons: 0 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', ...at, ...held, clickCount: clicks }],
  ];
}

module.exports = { parse, keyCommands, mouseCommands, LEAVE, ALT, CTRL, SHIFT, WHEEL_STEP };
