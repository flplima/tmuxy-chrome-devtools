> [!WARNING]
> _Early version, a spike. Not on GitHub yet. Tested on Linux only so far, against a headless Chrome 150._

# tmuxy-chrome-devtools

Watch a Chrome page in a pane. Read-only for now: you see the page, you can't touch it.

## why?

An agent drives a browser somewhere you can't see. You alt-tab, or you ask it for a screenshot. This [tmuxy](https://tmuxy.sh) plugin puts the page in a pane next to the agent, live.

- **Any Chrome with a DevTools port**: yours, a headless one, or the one your agent's browser tool started.
- **Read-only**: the plugin sends Chrome three commands, all about the screencast. No key or click reaches the page.
- **Just a terminal program**: each frame is an image in the pane (the Kitty graphics protocol). No page, no server, no packages. It needs node 22 or newer.

## install

```sh
tmuxy plugin install --path ~/projects/tmuxy-chrome-devtools   # it needs node 22+
```

## use

Start a Chrome with a DevTools port, on this machine only:

```sh
google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-watch
```

Then a pane's menu: Plugins, "Watch Chrome…". It opens a split beside the pane. With more than one page open it asks which one. Or from a shell:

```sh
tmuxy plugin chrome                       # the Chrome on port 9222
tmuxy plugin chrome --endpoint 9333 docs  # another port, and the page with "docs" in its address or title
tmuxy plugin chrome --fps 15              # default 5, up to 30
tmuxy plugin chrome --list                # the pages, and nothing else
```

`q` or Ctrl+C closes it. The first row shows the page's title and address, and how many frames a second it draws ("still" when the page is not changing).

To watch the browser an agent drives with [agent-browser](https://github.com/vercel-labs/agent-browser):

```sh
tmuxy plugin chrome --endpoint "$(agent-browser --session my-task get cdp-url)"
```

## settings

```sh
tmuxy plugin config chrome-devtools endpoint http://127.0.0.1:9333   # default http://127.0.0.1:9222
tmuxy plugin config chrome-devtools fps 15                           # default 5
tmuxy plugin config chrome-devtools quality 80                       # default 60
tmuxy plugin config chrome-devtools format png                       # default jpeg
```

## good to know

- **A DevTools port is the whole browser.** Whoever reaches it can read every page and cookie and drive Chrome. The plugin only watches, but the port does not know that. Keep it on `127.0.0.1`.
- **What is on the page is on your screen**, passwords included, for anyone who can see this tmuxy session.
- **The plugin sends three commands**: start the screencast, "I got that frame", stop the screencast. `lib/cdp.js` refuses any other, and a test holds that list.
- The picture is asked for at about the pane's size (10 by 20 pixels a cell), so a small pane gets a small picture. On a high-density screen it looks soft.
- A frame is a JPEG by default. That is not what the Kitty protocol names (PNG), and tmuxy takes it anyway. For a terminal that does not, use `--format png`, about three times the bytes.
- Measured on one machine, with tmuxy in a browser on the same machine: 5, 15 and 30 frames a second are all shown as asked, about 11 KiB a frame.

## not yet

- Clicks, keys and scrolling. This version only watches.
- The DevTools panels themselves (elements, console, network).
- A Chrome on another machine than tmuxy's server has not been tried, nor a slow link, nor a Chrome with a window.

## development

```sh
tmuxy plugin install --path .   # a live link: edits apply at once
./test/run                      # node --test; a stand-in Chrome, no real browser
```

## license

MIT
