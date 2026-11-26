'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, keyCommands, mouseCommands, ALT, CTRL, SHIFT, WHEEL_STEP } = require('../lib/input');

const ESC = '\x1b';
const key = (name, modifiers = 0) => ({ type: 'key', key: name, modifiers });
const char = (text, modifiers = 0) => ({ type: 'char', text, modifiers });

test('typed characters are one event each, whatever the alphabet', () => {
  assert.deepEqual(parse('aZ 9'), [char('a'), char('Z'), char(' '), char('9')]);
  assert.deepEqual(parse('é日😀'), [char('é'), char('日'), char('😀')]);
});

test('the keys with a name', () => {
  assert.deepEqual(parse('\r\n\t\x7f\b'), [key('Enter'), key('Enter'), key('Tab'), key('Backspace'), key('Backspace')]);
  assert.deepEqual(parse(`${ESC}[A${ESC}[B${ESC}[C${ESC}[D`), [key('ArrowUp'), key('ArrowDown'), key('ArrowRight'), key('ArrowLeft')]);
  assert.deepEqual(parse(`${ESC}OA${ESC}OH${ESC}OF`), [key('ArrowUp'), key('Home'), key('End')]);
  assert.deepEqual(parse(`${ESC}[H${ESC}[F${ESC}[1~${ESC}[4~`), [key('Home'), key('End'), key('Home'), key('End')]);
  assert.deepEqual(parse(`${ESC}[2~${ESC}[3~${ESC}[5~${ESC}[6~`), [key('Insert'), key('Delete'), key('PageUp'), key('PageDown')]);
  assert.deepEqual(parse(ESC), [key('Escape')]);
});

test('the modifiers a terminal can say', () => {
  assert.deepEqual(parse(`${ESC}[Z`), [key('Tab', SHIFT)]);
  assert.deepEqual(parse(`${ESC}[1;5C`), [key('ArrowRight', CTRL)]);
  assert.deepEqual(parse(`${ESC}[1;2A`), [key('ArrowUp', SHIFT)]);
  assert.deepEqual(parse(`${ESC}[3;3~`), [key('Delete', ALT)]);
  assert.deepEqual(parse(`${ESC}[1;8D`), [key('ArrowLeft', SHIFT | ALT | CTRL)]);
  assert.deepEqual(parse('\x01\x1a'), [char('a', CTRL), char('z', CTRL)]);
  assert.deepEqual(parse(`${ESC}x${ESC}é`), [char('x', ALT), char('é', ALT)]);
});

test('Ctrl+] is the one key the page never gets', () => {
  assert.deepEqual(parse('a\x1db'), [char('a'), { type: 'leave' }, char('b')]);
});

test('a paste is one event, and nothing in it is read as a key', () => {
  const pasted = `line one\r${ESC}[A\x1d\x03 end`;
  assert.deepEqual(parse(`x${ESC}[200~${pasted}${ESC}[201~y`), [char('x'), { type: 'paste', text: pasted }, char('y')]);
  assert.deepEqual(parse(`${ESC}[200~cut short`), [{ type: 'paste', text: 'cut short' }]);
  assert.deepEqual(parse(`${ESC}[200~${ESC}[201~`), []);
});

test('a sequence with no key behind it is dropped whole, never typed', () => {
  assert.deepEqual(parse(`a${ESC}[?2004h${ESC}[15~${ESC}[I${ESC}[>1;2cb`), [char('a'), char('b')]);
  assert.deepEqual(parse('\x00\x1c\x1e\x1f'), []);
});

test('mouse reports: press, release, drag, the wheel, the three buttons', () => {
  const at = { col: 12, row: 7, modifiers: 0 };
  assert.deepEqual(parse(`${ESC}[<0;12;7M`), [{ type: 'mouse', button: 'left', release: false, motion: false, ...at }]);
  assert.deepEqual(parse(`${ESC}[<0;12;7m`), [{ type: 'mouse', button: 'left', release: true, motion: false, ...at }]);
  assert.deepEqual(parse(`${ESC}[<1;12;7M`)[0].button, 'middle');
  assert.deepEqual(parse(`${ESC}[<2;12;7M`)[0].button, 'right');
  assert.deepEqual(parse(`${ESC}[<32;12;7M`), [{ type: 'mouse', button: 'left', release: false, motion: true, ...at }]);
  assert.deepEqual(parse(`${ESC}[<64;12;7M${ESC}[<65;12;7M`), [
    { type: 'wheel', down: false, ...at },
    { type: 'wheel', down: true, ...at },
  ]);
  assert.equal(parse(`${ESC}[<20;1;1M`)[0].modifiers, SHIFT | CTRL);
});

const methods = (commands) => commands.map(([method, params]) => `${method}:${params.type || 'text'}`);

test('a letter is a key press that types, and its release', () => {
  const [[, down], [, up]] = keyCommands(char('a'));
  assert.deepEqual(down, { type: 'keyDown', text: 'a', unmodifiedText: 'a', key: 'a', windowsVirtualKeyCode: 65, modifiers: 0, code: 'KeyA' });
  assert.deepEqual(up, { type: 'keyUp', key: 'a', windowsVirtualKeyCode: 65, modifiers: 0, code: 'KeyA' });
  assert.equal(keyCommands(char('A'))[0][1].modifiers, SHIFT);
  assert.equal(keyCommands(char('7'))[0][1].code, 'Digit7');
  assert.equal(keyCommands(char('!'))[0][1].text, '!');
});

test('with Ctrl or Alt a key is a shortcut: it is pressed, and types nothing', () => {
  const [[, down]] = keyCommands(char('a', CTRL));
  assert.equal(down.type, 'rawKeyDown');
  assert.equal(down.text, undefined);
  assert.equal(down.modifiers, CTRL);
  assert.equal(keyCommands(char('f', ALT))[0][1].type, 'rawKeyDown');
});

test('Enter types a return, the other named keys only press', () => {
  assert.deepEqual(keyCommands(key('Enter'))[0][1], { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 });
  for (const [name, vk] of [['Tab', 9], ['Backspace', 8], ['Escape', 27], ['ArrowDown', 40], ['PageUp', 33], ['Delete', 46]]) {
    const commands = keyCommands(key(name, SHIFT));
    assert.deepEqual(methods(commands), ['Input.dispatchKeyEvent:rawKeyDown', 'Input.dispatchKeyEvent:keyUp']);
    assert.equal(commands[0][1].windowsVirtualKeyCode, vk);
    assert.equal(commands[0][1].modifiers, SHIFT);
  }
  assert.deepEqual(keyCommands(key('F13')), []);
});

test('a character with no key, and a paste, are inserted as text', () => {
  assert.deepEqual(keyCommands(char('é')), [['Input.insertText', { text: 'é' }]]);
  assert.deepEqual(keyCommands(char('😀')), [['Input.insertText', { text: '😀' }]]);
  assert.deepEqual(keyCommands({ type: 'paste', text: 'a\nb' }), [['Input.insertText', { text: 'a\nb' }]]);
  assert.deepEqual(keyCommands({ type: 'leave' }), []);
});

test('a press moves the pointer there first, then presses; a release lets go', () => {
  const press = { type: 'mouse', button: 'left', release: false, motion: false, modifiers: SHIFT };
  assert.deepEqual(mouseCommands(press, { x: 10.4, y: 20.6 }, 2), [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 21, modifiers: SHIFT, button: 'none', buttons: 0 }],
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 21, modifiers: SHIFT, button: 'left', buttons: 1, clickCount: 2 }],
  ]);
  assert.deepEqual(mouseCommands({ ...press, release: true }, { x: 10, y: 21 }, 2), [
    ['Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 21, modifiers: SHIFT, button: 'left', buttons: 0, clickCount: 2 }],
  ]);
  assert.equal(mouseCommands({ ...press, button: 'right' }, { x: 1, y: 1 })[1][1].buttons, 2);
});

test('a drag is the pointer moving with the button held, and the wheel scrolls a step', () => {
  const drag = { type: 'mouse', button: 'left', release: false, motion: true, modifiers: 0 };
  assert.deepEqual(mouseCommands(drag, { x: 5, y: 6 }), [
    ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 6, modifiers: 0, button: 'left', buttons: 1 }],
  ]);
  assert.equal(mouseCommands({ type: 'wheel', down: true, modifiers: 0 }, { x: 5, y: 6 })[0][1].deltaY, WHEEL_STEP);
  assert.equal(mouseCommands({ type: 'wheel', down: false, modifiers: 0 }, { x: 5, y: 6 })[0][1].deltaY, -WHEEL_STEP);
});

test('an event off the picture sends nothing', () => {
  assert.deepEqual(mouseCommands({ type: 'mouse', button: 'left', release: false, motion: false, modifiers: 0 }, null), []);
  assert.deepEqual(mouseCommands({ type: 'wheel', down: true, modifiers: 0 }, null), []);
});
