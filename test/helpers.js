'use strict';
// A stand-in for Chrome's page socket: records what the plugin sends, and
// lets a test push frames.
function fakeSocket() {
  const sockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.listeners = {};
      sockets.push(this);
      setImmediate(() => {
        this.readyState = 1;
        this.emit('open', {});
      });
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    emit(type, event) {
      for (const fn of this.listeners[type] || []) fn(event);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    close() {
      this.readyState = 3;
      this.emit('close', {});
    }
    // What Chrome would send.
    frame(sessionId, data = 'QUJD', metadata = { deviceWidth: 1280, deviceHeight: 713 }) {
      this.emit('message', { data: JSON.stringify({ method: 'Page.screencastFrame', params: { data, sessionId, metadata } }) });
    }
    methods() {
      return this.sent.map((m) => m.method);
    }
  }
  return { FakeWebSocket, sockets };
}

// A clock and a timer the test turns by hand.
function fakeClock() {
  let time = 0;
  let timers = [];
  return {
    now: () => time,
    setTimeout: (fn, ms) => timers.push({ at: time + ms, fn }),
    advance(ms) {
      const until = time + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((t) => t !== next);
        time = next.at;
        next.fn();
      }
      time = until;
    },
  };
}

// An output that takes writes at once and keeps them.
function fakeOut() {
  const writes = [];
  return { writes, write: (text, done) => (writes.push(text), done && done()) };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

module.exports = { fakeSocket, fakeClock, fakeOut, settle };
