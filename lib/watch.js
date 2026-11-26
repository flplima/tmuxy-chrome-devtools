'use strict';
// The loop: frames come in from Chrome, and at most `fps` of them a second
// are drawn. A frame that arrives too soon waits for its turn, and a newer
// one takes its place, so what is drawn last is always the page's last state.

const { openPage } = require('./cdp');
const { frame, statusLine, pixels, CLEAR } = require('./frame');

function watch({ page, out, size, inTmux, fps, quality, format = 'jpeg', onEnd, deps = {} }) {
  const now = deps.now || Date.now;
  const later = deps.setTimeout || setTimeout;
  const interval = 1000 / Math.max(1, fps);
  const drawn = []; // when each of the last frames was drawn, for the rate
  let shown = { title: page.title, url: page.url };
  let total = 0;
  let ended = false;

  let waiting = null; // the newest frame not drawn yet
  let unanswered = []; // frames Chrome still waits to hear about
  let lastDraw = -Infinity;
  let scheduled = false;
  let writing = false;

  const rate = () => {
    const cutoff = now() - 1000;
    while (drawn.length && drawn[0] < cutoff) drawn.shift();
    return drawn.length;
  };
  const note = () => (total === 0 ? 'waiting for a frame' : rate() === 0 ? 'still' : `${rate()} fps`);
  const status = () => statusLine(shown, note(), size().cols);

  function schedule() {
    if (scheduled || writing || ended || !waiting) return;
    scheduled = true;
    later(draw, Math.max(0, lastDraw + interval - now()));
  }

  function draw() {
    scheduled = false;
    if (ended || !waiting) return;
    const data = waiting;
    const answers = unanswered;
    waiting = null;
    unanswered = [];
    lastDraw = now();
    const bytes = frame(data, size(), inTmux);
    if (bytes) {
      total += 1;
      drawn.push(lastDraw);
    }
    writing = true;
    // Chrome sends no more than a couple of frames ahead of the answers, so
    // answering only once a frame is written keeps it from encoding frames
    // nobody will see.
    out.write(bytes + status(), () => {
      writing = false;
      for (const sessionId of answers) connection.ack(sessionId);
      schedule();
    });
  }

  const connection = openPage(page, {
    WebSocket: deps.WebSocket,
    onFrame: (params) => {
      if (ended) return;
      waiting = params.data;
      unanswered.push(params.sessionId);
      schedule();
    },
    onClose: (why) => end(why),
  });

  const start = () => connection.start({ format, quality, ...pixels(size()) });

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

  return {
    // The pane changed size: ask for frames that fit it.
    resize() {
      if (ended) return;
      out.write(CLEAR + status());
      connection.stop();
      start();
    },
    // The page's title or address changed, or a second passed.
    refresh(next) {
      if (ended) return;
      if (next) shown = { title: next.title, url: next.url };
      out.write(status());
    },
    stop: () => end('stopped'),
    frames: () => total,
  };
}

module.exports = { watch };
