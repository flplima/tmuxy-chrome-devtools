'use strict';
// tmuxy plugin chrome, and the "Watch Chrome…" action.

const readline = require('node:readline');
const { CdpError, endpointOf, listPages, pickPage } = require('./cdp');
const { watch } = require('./watch');
const { printable, clip, ENTER, LEAVE } = require('./frame');

const USAGE = `Usage: tmuxy plugin chrome [--endpoint URL] [--fps N] [--quality N] [--format jpeg|png] [page]
       tmuxy plugin chrome --list [--json] [--endpoint URL]

Watch a Chrome page in this pane. Read-only: no key or click reaches the page.

  page            The page to watch: its id, or a word from its address or
                  title. Without it you pick from a list.
  --endpoint URL  Where Chrome's DevTools port is (default: the endpoint
                  setting, http://127.0.0.1:9222). A bare port works too.
  --fps N         At most this many frames a second (default 5)
  --quality N     JPEG quality, 1 to 100 (default 60)
  --format F      jpeg is light. png is what the Kitty protocol names, for a
                  terminal that takes nothing else (default jpeg)
  --list          Print the pages and exit

q or Ctrl+C closes it.
`;

function fail(message, code = 1) {
  process.stderr.write(`chrome: ${message}\n`);
  process.exit(code);
}

function settings() {
  try {
    return JSON.parse(process.env.TMUXY_PLUGIN_CONTEXT_JSON || '{}').settings || {};
  } catch {
    return {};
  }
}

function wholeNumber(text, name, min, max) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${name} takes a number from ${min} to ${max}`, 2);
  return n;
}

function parse(argv) {
  const set = settings();
  const options = {
    endpoint: set.endpoint || 'http://127.0.0.1:9222',
    fps: set.fps ?? 5,
    quality: set.quality ?? 60,
    format: set.format || 'jpeg',
    list: false,
    json: false,
    page: '',
  };
  const args = [...argv];
  while (args.length) {
    const arg = args.shift();
    const value = (name) => {
      if (!args.length) fail(`${name} needs a value`, 2);
      return args.shift();
    };
    if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (arg === '--endpoint') options.endpoint = value(arg);
    else if (arg === '--fps') options.fps = value(arg);
    else if (arg === '--quality') options.quality = value(arg);
    else if (arg === '--format') options.format = value(arg);
    else if (arg === '--list') options.list = true;
    else if (arg === '--json') options.json = true;
    else if (arg.startsWith('-')) fail(`unknown option '${arg}' (see --help)`, 2);
    else if (options.page) fail(`one page at a time: '${options.page}' and '${arg}'`, 2);
    else options.page = arg;
  }
  options.fps = wholeNumber(options.fps, '--fps', 1, 30);
  options.quality = wholeNumber(options.quality, '--quality', 1, 100);
  if (options.format !== 'jpeg' && options.format !== 'png') fail('--format takes jpeg or png', 2);
  return options;
}

function describe(pages, cols) {
  return pages
    .map((p, i) => clip(`  ${i + 1}. ${printable(p.title) || '(no title)'}  ${printable(p.url)}`, cols))
    .join('\n');
}

async function ask(pages) {
  process.stdout.write(`Chrome pages\n\n${describe(pages, process.stdout.columns || 80)}\n\n`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.question('Number (empty to cancel): ', resolve);
    rl.once('close', () => resolve(''));
  });
  rl.close();
  const n = Number(answer.trim());
  return Number.isInteger(n) && n >= 1 && n <= pages.length ? pages[n - 1] : null;
}

async function main(argv) {
  const options = parse(argv);
  const endpoint = endpointOf(options.endpoint);
  const pages = await listPages(endpoint);

  if (options.list) {
    if (options.json) process.stdout.write(`${JSON.stringify(pages.map(({ id, title, url }) => ({ id, title, url })))}\n`);
    else if (pages.length) process.stdout.write(`${pages.map((p) => `${p.id}\t${printable(p.title)}\t${printable(p.url)}`).join('\n')}\n`);
    return;
  }
  if (!pages.length) fail(`the Chrome at ${endpoint} has no page open`);
  if (!process.stdout.isTTY || !process.stdin.isTTY) fail('watching needs a terminal: run it in a pane', 2);

  let page = pickPage(pages, options.page);
  if (!page && options.page) fail(`no single page matches '${options.page}' (see --list)`, 3);
  if (!page) page = await ask(pages);
  if (!page) return;

  const out = process.stdout;
  const size = () => ({ cols: out.columns || 80, rows: out.rows || 24 });
  let timer = null;
  let leaving = false;
  const leave = (message, code = 0) => {
    if (leaving) return;
    leaving = true;
    clearInterval(timer);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    out.write(LEAVE, () => {
      if (message) process.stderr.write(`chrome: ${message}\n`);
      process.exit(code);
    });
  };

  out.write(ENTER);
  const watcher = watch({
    page,
    out,
    size,
    inTmux: Boolean(process.env.TMUX),
    fps: options.fps,
    quality: options.quality,
    format: options.format,
    onEnd: (why) => leave(why === 'stopped' ? '' : why),
  });

  // Once a second: the rate on the status line, and the page's title and
  // address, which change as it navigates.
  let tick = 0;
  timer = setInterval(async () => {
    tick += 1;
    let next = null;
    if (tick % 3 === 0) {
      const now = await listPages(endpoint).catch(() => null);
      next = now && now.find((p) => p.id === page.id);
    }
    watcher.refresh(next);
  }, 1000);

  out.on('resize', () => watcher.resize());
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (data) => {
    const key = data.toString('latin1');
    if (key === 'q' || key === 'Q' || key === '\x03') watcher.stop();
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => watcher.stop());
}

main(process.argv.slice(2)).catch((error) => {
  if (process.stdout.isTTY) process.stdout.write(LEAVE);
  fail(error instanceof CdpError ? error.message : error.stack || String(error));
});
