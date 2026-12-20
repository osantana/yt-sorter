# YouTube Playlist Duration Sorter

A Chrome extension that sorts a YouTube playlist by video duration — not just visually: it
permanently reorders the video positions in the playlist itself. It works with any playlist you
can edit, including **Watch Later**.

## How it works

The official YouTube Data API cannot access the Watch Later playlist, so this extension takes a
different route: it runs directly on the playlist page and uses YouTube's own internal API
(InnerTube), authenticated with your existing browser session.

When you click one of the sort buttons, the extension:

1. Fetches the full playlist (following pagination, so playlists larger than 100 videos work).
2. Sorts the videos by duration. Videos without a duration (deleted, private, or upcoming) are
   kept at the end.
3. Computes the minimal set of move operations and sends one reorder request per move, throttled
   to avoid rate limiting.
4. Reloads the page so YouTube shows the new order.

No data leaves your browser: every request goes to `youtube.com` using your own session.

## Local setup

Requirements: Google Chrome 111+ and Node.js 20+ (for the tests only — the extension itself has
no build step and no dependencies).

1. Clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the repository root (the directory containing
   `manifest.json`).

## Usage

1. Sign in to YouTube and open a playlist page you can edit, e.g.
   `https://www.youtube.com/playlist?list=WL` (Watch Later).
2. A **Sort by duration** panel appears in the bottom-right corner.
3. Click a sort: **Shortest first**, **Longest first**, **Most watched** (by watch
   progress, 100% → 0%), or **By channel** (groups videos by channel; channels with the
   most recently published video come first, newest first inside each group).
4. Wait for the progress indicator to finish. The page reloads with the playlist reordered.

**Stop** interrupts a sort in progress; moves already applied are kept.

The panel also offers **Remove unavailable** — it finds the deleted/private entries via the
API (even when YouTube hides them from the page), lists them, and removes them after a
confirmation dialog. This cannot be undone.

## Limitations

- You can only sort playlists your account can edit (your own playlists and Watch Later).
- Reordering happens one video per request. Large playlists take a while (roughly 3 videos per
  second, and only videos that are out of place are moved).
- The extension relies on YouTube's internal, undocumented API. A YouTube change can break it
  until the extension is updated.

## Internationalization

Manifest strings use the standard Chrome `_locales` mechanism (`_locales/en/messages.json`).
UI strings live in a single `STRINGS` table in [content.js](src/content.js) because
`chrome.i18n` is not reachable from MAIN-world content scripts; adding a locale means providing
a translated table there and locale files under `_locales/`.

## Tests

The sorting and move-planning logic is pure and lives in [lib.js](src/lib.js), tested with the
Node.js built-in test runner:

```sh
make test
```

## Submitting pull requests

1. Create a feature branch from `main`.
2. Keep commits small, with messages starting with an imperative verb (Fix, Add, Change, …).
3. Run `make test` and make sure it passes.
4. Open a pull request with enough context for review — small, focused PRs only.

## Credits

Created by [Osvaldo Santana Neto](https://github.com/osantana), developed in pair with
[Claude Code](https://claude.com/claude-code).

## License

Released under the [Anti-Capitalist Software License v1.4](LICENSE) — free for
individuals, non-profits, educational institutions, and worker-owned organizations.
See [anticapitalist.software](https://anticapitalist.software/) for details.

## Deployment

The extension is distributed through the Chrome Web Store:

1. Bump `version` in `manifest.json` (and `package.json`).
2. Run `make package` to produce `yt-playlist-duration-sorter.zip`.
3. Upload the zip in the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole)
   and submit for review.
