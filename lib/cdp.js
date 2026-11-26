'use strict';
// The DevTools protocol, as far as watching goes: list the pages, open one
// page's socket, and ask for its screencast. Nothing here can change a page.

// The methods this plugin sends while it only watches. `send` refuses any
// other, so a later edit cannot make the plugin click or navigate by accident.
const READ_ONLY = new Set(['Page.startScreencast', 'Page.screencastFrameAck', 'Page.stopScreencast']);

// What the interactive mode adds: a click, a key, typed text. They are
// refused until the user turns that mode on, and again once it is off.
const INPUT = new Set(['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText']);

class CdpError extends Error {}

// `http://host:port`, from what the user gave: that, a bare port, host:port,
// or the ws:// address of a browser or a page.
function endpointOf(text) {
  let raw = String(text ?? '').trim();
  if (!raw) throw new CdpError('no endpoint: give one, like http://127.0.0.1:9222');
  if (/^\d+$/.test(raw)) raw = `http://127.0.0.1:${raw}`;
  if (!/^[a-z]+:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new CdpError(`'${text}' is not an address`);
  }
  const scheme = { 'http:': 'http:', 'https:': 'https:', 'ws:': 'http:', 'wss:': 'https:' }[url.protocol];
  if (!scheme) throw new CdpError(`'${text}' is not an http or ws address`);
  return `${scheme}//${url.host}`;
}

// Chrome writes a page's title into its list escaped as for HTML.
const ENTITIES = { '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
function unescape(text) {
  return String(text ?? '').replace(/&(?:quot|#39|lt|gt|amp);/g, (entity) => ENTITIES[entity]);
}

// The pages a browser has open, as Chrome lists them.
async function listPages(endpoint, { fetch = globalThis.fetch, timeoutMs = 5000 } = {}) {
  let response;
  try {
    response = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new CdpError(
      `no Chrome answers at ${endpoint} (${error.cause?.code || error.cause?.errors?.[0]?.code || error.name}). ` +
        'Start one with --remote-debugging-port, or pass --endpoint',
    );
  }
  if (!response.ok) throw new CdpError(`${endpoint} answered ${response.status}, not a list of pages`);
  let targets;
  try {
    targets = await response.json();
  } catch {
    throw new CdpError(`${endpoint} did not answer with a list of pages`);
  }
  if (!Array.isArray(targets)) throw new CdpError(`${endpoint} did not answer with a list of pages`);
  return targets
    .filter((t) => t && t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
    .map((t) => ({ id: String(t.id), title: unescape(t.title), url: String(t.url ?? ''), socket: t.webSocketDebuggerUrl }));
}

// The page a word names: its id, or the one page whose address or title
// holds the word. Nothing, or more than one, is for the caller to ask about.
function pickPage(pages, word) {
  if (!word) return pages.length === 1 ? pages[0] : null;
  const byId = pages.find((p) => p.id === word);
  if (byId) return byId;
  const needle = word.toLowerCase();
  const hits = pages.filter((p) => p.url.toLowerCase().includes(needle) || p.title.toLowerCase().includes(needle));
  return hits.length === 1 ? hits[0] : null;
}

// One page's socket. `onFrame` gets each screencast frame; `onClose` runs
// once, when the page or the browser goes away.
function openPage(page, { WebSocket = globalThis.WebSocket, onFrame, onClose }) {
  const socket = new WebSocket(page.socket);
  let nextId = 1;
  let closed = false;
  const done = (why) => {
    if (closed) return;
    closed = true;
    onClose(why);
  };

  let inputAllowed = false;
  const send = (method, params = {}) => {
    if (!READ_ONLY.has(method) && !(inputAllowed && INPUT.has(method))) {
      throw new CdpError(`${method} is not allowed${INPUT.has(method) ? ' while read-only' : ''}`);
    }
    if (closed || socket.readyState !== 1) return;
    socket.send(JSON.stringify({ id: nextId++, method, params }));
  };

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(typeof event.data === 'string' ? event.data : '');
    } catch {
      return;
    }
    if (message.method === 'Page.screencastFrame' && message.params) onFrame(message.params);
  });
  socket.addEventListener('close', () => done('the page closed'));
  socket.addEventListener('error', () => done('the connection to the page failed'));

  const opened = new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new CdpError(`could not open ${page.socket}`)), { once: true });
  });

  return {
    opened,
    start: (options) => send('Page.startScreencast', options),
    ack: (sessionId) => send('Page.screencastFrameAck', { sessionId }),
    stop: () => send('Page.stopScreencast'),
    // The interactive mode's switch, and the one door input goes through.
    allowInput: (allowed) => {
      inputAllowed = Boolean(allowed);
    },
    input: (method, params) => send(method, params),
    close: () => {
      closed = true;
      try {
        socket.close();
      } catch {
        // already gone
      }
    },
  };
}

module.exports = { CdpError, READ_ONLY, INPUT, endpointOf, listPages, pickPage, openPage };
