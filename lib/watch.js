'use strict';
// The loop: frames come in from Chrome, and at most `fps` of them a second
// are drawn. A frame that arrives too soon waits for its turn, and a newer
// one takes its place, so what is drawn last is always the page's last state.
//
// While the interactive mode is on, keys and clicks go the other way.

const { openPage } = require('./cdp');
const { frame, fit, toPage, toPageFromPixels, statusLine, pixels, CLEAR, DEFAULT_CELL } = require('./frame');
const { keyCommands, mouseCommands } = require('./input');

const DOUBLE_CLICK_MS = 500;

function watch({ page, out, size, inTmux, fps, quality, format = 'jpeg', cell: firstCell = DEFAULT_CELL, pixelMouse = false, onEnd, deps = {} }) {
  let cell = firstCell;
  const now = deps.now || Date.now;
  const later = deps.setTimeout || setTimeout;
  const interval = 1000 / Math.max(1, fps);
  const drawn = []; // when each of the last frames was drawn, for the rate
  let shown = { title: page.title, url: page.url };
  let total = 0;
  let ended = false;
  let interactive = false;

  let waiting = null; // the newest frame not drawn yet
  let unanswered = []; // frames Chrome still waits to hear about
  let lastDraw = -Infinity;
  let scheduled = false;
  let writing = false;

  // Where the picture is on the pane and how big the page is: what a click
  // is measured against. Set by each frame that is drawn.
  let box = null;
  let viewport = null;
  let lastPress = { at: -Infinity, col: 0, row: 0, clicks: 0 };

  const rate = () => {
    const cutoff = now() - 1000;
    while (drawn.length && drawn[0] < cutoff) drawn.shift();
    return drawn.length;
  };
  const note = () => (total === 0 ? 'waiting for a frame' : rate() === 0 ? 'still' : `${rate()} fps`);
  const status = () => statusLine(shown, note(), size().cols, interactive);

  function schedule() {
    if (scheduled || writing || ended || !waiting) return;
    scheduled = true;
    later(draw, Math.max(0, lastDraw + interval - now()));
  }

  function draw() {
    scheduled = false;
    if (ended || !waiting) return;
    const next = waiting;
    const answers = unanswered;
    waiting = null;
    unanswered = [];
    lastDraw = now();
    const width = Number(next.metadata?.deviceWidth) || 0;
    const height = Number(next.metadata?.deviceHeight) || 0;
    const nextBox = fit(size(), width > 0 && height > 0 ? width / height : 16 / 10, cell);
    const bytes = frame(next.data, nextBox, inTmux);
    // A picture that covers fewer cells than the last one leaves its edges
    // behind: clear first.
    const shrank = box && (nextBox.cols < box.cols || nextBox.rows < box.rows);
    if (bytes) {
      total += 1;
      drawn.push(lastDraw);
      box = nextBox;
      viewport = width > 0 && height > 0 ? { width, height } : null;
    }
    writing = true;
    // Chrome sends no more than a couple of frames ahead of the answers, so
    // answering only once a frame is written keeps it from encoding frames
    // nobody will see.
    out.write((shrank ? CLEAR : '') + bytes + status(), () => {
      writing = false;
      for (const sessionId of answers) connection.ack(sessionId);
      schedule();
    });
  }

  const connection = openPage(page, {
    WebSocket: deps.WebSocket,
    onFrame: (params) => {
      if (ended) return;
      waiting = params;
      unanswered.push(params.sessionId);
      schedule();
    },
    onClose: (why) => end(why),
  });

  const start = () => connection.start({ format, quality, ...pixels(size(), cell) });

  function end(why) {
    if (ended) return;
    ended = true;
    connection.close();
    onEnd(why);
  }

  connection.opened.then(
    () => {
      if (ended) return;
      out.write(status());
      start();
    },
    (error) => end(error.message),
  );

  // How many presses this one makes at its cell: 2 is a double click.
  function clicksOf(event) {
    const again = now() - lastPress.at <= DOUBLE_CLICK_MS && lastPress.col === event.col && lastPress.row === event.row;
    lastPress = { at: now(), col: event.col, row: event.row, clicks: again ? Math.min(3, lastPress.clicks + 1) : 1 };
    return lastPress.clicks;
  }

  return {
    // The pane changed size: ask for frames that fit it.
    resize() {
      if (ended) return;
      box = null;
      out.write(CLEAR + status());
      connection.stop();
      start();
    },
    // tmuxy announced another cell size (a font change, another client):
    // the picture is fitted and clicks are placed with the new one.
    setCell(next) {
      if (ended || (next.width === cell.width && next.height === cell.height)) return;
      cell = next;
      this.resize();
    },
    // The page's title or address changed, or a second passed.
    refresh(next) {
      if (ended) return;
      if (next) shown = { title: next.title, url: next.url };
      out.write(status());
    },
    // The interactive mode, on or off. Off is how it starts, and while it is
    // off the connection refuses every input command.
    setInteractive(on) {
      if (ended) return;
      interactive = Boolean(on);
      connection.allowInput(interactive);
      out.write(status());
    },
    interactive: () => interactive,
    // One key or mouse event from the terminal, sent to the page. Ignored
    // while read-only, and a click outside the picture goes nowhere.
    input(event) {
      if (ended || !interactive) return;
      let commands = [];
      if (event.type === 'mouse' || event.type === 'wheel') {
        if (!box || !viewport) return;
        // The terminal says a cell, or with SGR-Pixels a pixel: `col` and `row` hold either.
        const point = (pixelMouse ? toPageFromPixels : toPage)(event.col, event.row, box, cell, viewport);
        const clicks = event.type === 'mouse' && !event.motion ? (event.release ? lastPress.clicks || 1 : clicksOf(event)) : 1;
        commands = mouseCommands(event, point, clicks);
      } else {
        commands = keyCommands(event);
      }
      for (const [method, params] of commands) connection.input(method, params);
    },
    stop: () => end('stopped'),
    frames: () => total,
  };
}

module.exports = { watch };
