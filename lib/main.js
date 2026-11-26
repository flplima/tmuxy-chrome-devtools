'use strict';
// tmuxy plugin chrome, and the "Watch Chrome…" action.

const readline = require('node:readline');
const { CdpError, endpointOf, listPages, pickPage } = require('./cdp');
const { watch } = require('./watch');
const { execFile } = require('node:child_process');
const { printable, clip, cellOf, ENTER, LEAVE, mouseOn, MOUSE_OFF } = require('./frame');
const { parse: parseInput } = require('./input');

const USAGE = `Usage: tmuxy plugin chrome [--endpoint URL] [--interactive] [--fps N] [--quality N] [--format jpeg|png] [page]
       tmuxy plugin chrome --list [--json] [--endpoint URL]

Watch a Chrome page in this pane. It starts read-only: no key or click
reaches the page until you press i.

  page            The page to watch: its id, or a word from its address or
                  title. Without it you pick from a list.
  --endpoint URL  Where Chrome's DevTools port is (default: the endpoint
                  setting, http://127.0.0.1:9222). A bare port works too.
  --interactive   Start with keys and clicks going to the page
  --fps N         At most this many frames a second (default 5)
  --quality N     JPEG quality, 1 to 100 (default 60)
  --format F      jpeg is light. png is what the Kitty protocol names, for a
                  terminal that takes nothing else (default jpeg)
  --cell WxH      A cell's size in pixels, which is what places a click.
                  Default: what tmuxy says (@tmuxy-cell-px), else the cell
                  setting, 9x24
  --list          Print the pages and exit

Read-only: i makes it interactive, q or Ctrl+C closes it.
Interactive: every key and click goes to the page. Ctrl+] goes back.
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
    cell: set.cell || '9x24',
    cellGiven: false,
    interactive: set.interactive === true,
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
    else if (arg === '--cell') {
      options.cell = value(arg);
      options.cellGiven = true;
    }
    else if (arg === '--interactive') options.interactive = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--json') options.json = true;
    else if (arg.startsWith('-')) fail(`unknown option '${arg}' (see --help)`, 2);
    else if (options.page) fail(`one page at a time: '${options.page}' and '${arg}'`, 2);
    else options.page = arg;
  }
  options.fps = wholeNumber(options.fps, '--fps', 1, 30);
  options.quality = wholeNumber(options.quality, '--quality', 1, 100);
  if (options.format !== 'jpeg' && options.format !== 'png') fail('--format takes jpeg or png', 2);
  const cell = cellOf(options.cell);
  if (!cell) fail(`--cell takes a width and a height in pixels, like 9x24, not '${options.cell}'`, 2);
  options.cell = cell;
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

// The cell size tmuxy announces (`@tmuxy-cell-px`), or null: an older tmuxy
// has no such option, and outside tmuxy there is no one to ask. A tmuxy that
// has it also reports the mouse in pixels and with no button held.
function announcedCell() {
  return new Promise((resolve) => {
    if (!process.env.TMUX) return resolve(null);
    execFile('tmuxy', ['run', 'display-message', '-p', '#{@tmuxy-cell-px}'], { timeout: 3000 }, (error, stdout) => {
      resolve(error ? null : cellOf(stdout.trim()));
    });
  });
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

  // `--cell` on the command line is the user's word; otherwise tmuxy's.
  const announced = options.cellGiven ? null : await announcedCell();
  const cell = announced || options.cell;
  const pixelMouse = Boolean(announced);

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
    cell,
    pixelMouse,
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
    // tmuxy forgets what a program asked for when its server restarts: ask again.
    if (tick % 3 === 0 && watcher.interactive()) out.write(mouseOn(pixelMouse));
    if (tick % 3 === 0 && pixelMouse) announcedCell().then((next) => next && watcher.setCell(next));
  }, 1000);

  // The terminal reports the mouse only while interactive: read-only, a
  // click stays tmuxy's own (focus, selection).
  const setInteractive = (on) => {
    out.write(on ? mouseOn(pixelMouse) : MOUSE_OFF);
    watcher.setInteractive(on);
  };

  out.on('resize', () => watcher.resize());
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (data) => {
    if (!watcher.interactive()) {
      const key = data.toString('latin1');
      if (key === 'q' || key === 'Q' || key === '\x03') watcher.stop();
      else if (key === 'i' || key === 'I') setInteractive(true);
      return;
    }
    for (const event of parseInput(data.toString('utf8'))) {
      if (event.type === 'leave') {
        setInteractive(false);
        return;
      }
      watcher.input(event);
    }
  });
  if (options.interactive) setInteractive(true);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => watcher.stop());
}

main(process.argv.slice(2)).catch((error) => {
  if (process.stdout.isTTY) process.stdout.write(LEAVE);
  fail(error instanceof CdpError ? error.message : error.stack || String(error));
});
