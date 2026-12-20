(() => {
  "use strict";

  if (globalThis.__ytPlaylistDurationSorterLoaded) return;
  globalThis.__ytPlaylistDurationSorterLoaded = true;

  const lib = globalThis.YTPlaylistDurationSorter;

  const MOVE_DELAY_MS = 350;
  const RETRY_DELAY_MS = 2000;
  const RELOAD_DELAY_MS = 1200;

  // UI strings are centralized here as i18n preparation. chrome.i18n is not
  // reachable from a MAIN-world content script, so a future locale switch only
  // has to replace this table (see README).
  const STRINGS = {
    panelTitle: "Sort by:",
    shortestFirst: "Shortest first",
    longestFirst: "Longest first",
    mostWatchedFirst: "Most watched",
    byChannel: "By channel",
    stop: "Stop",
    checkingUnavailable: "Checking for unavailable videos…",
    noUnavailable: "No unavailable videos found.",
    unavailableFound: (titles) => `${titles.length} unavailable: ${titles.join(" · ")}`,
    removeUnavailable: "Remove unavailable",
    confirmRemove: (count) => `Remove ${count} unavailable videos from this playlist? This cannot be undone.`,
    removing: (done, total) => `Removing… ${done}/${total}`,
    removed: (count) => `Removed ${count} videos. Reloading…`,
    loadingPlaylist: (count) => `Loading playlist… ${count} videos found`,
    moving: (done, total) => `Moving videos… ${done}/${total}`,
    alreadySorted: "Playlist is already in this order.",
    done: "Done. Reloading…",
    stopped: "Stopped. Reloading…",
    notSignedIn: "Sign in to YouTube to sort playlists.",
    notEditable: "This playlist cannot be edited from your account.",
    incompleteLoad: (loaded, total) =>
      `Only ${loaded} of ${total} videos could be loaded, so the playlist was left unchanged. Reload the page and try again.`,
    pageDataUnavailable: "Could not read the YouTube page configuration. Reload the page and try again.",
    requestFailed: (status) => `YouTube request failed (HTTP ${status}). Try again later.`,
    moveFailed: "YouTube rejected a reorder request. Try again later.",
  };

  class SorterError extends Error {}

  const state = {
    running: false,
    stopRequested: false,
  };

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function currentPlaylistId() {
    if (location.pathname !== "/playlist") return null;
    return new URLSearchParams(location.search).get("list");
  }

  function getYtConfig(key) {
    return globalThis.ytcfg?.get?.(key);
  }

  function getSapisid() {
    const cookies = document.cookie.split("; ");
    for (const name of ["SAPISID", "__Secure-3PAPISID"]) {
      const cookie = cookies.find((entry) => entry.startsWith(`${name}=`));
      if (cookie) return cookie.slice(name.length + 1);
    }
    return null;
  }

  async function buildAuthorizationHeader(sapisid) {
    const timestamp = Math.floor(Date.now() / 1000);
    const input = new TextEncoder().encode(`${timestamp} ${sapisid} ${location.origin}`);
    const digest = await crypto.subtle.digest("SHA-1", input);
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `SAPISIDHASH ${timestamp}_${hex}`;
  }

  async function innertubePost(path, payload) {
    const apiKey = getYtConfig("INNERTUBE_API_KEY");
    const context = getYtConfig("INNERTUBE_CONTEXT");
    if (!apiKey || !context) throw new SorterError(STRINGS.pageDataUnavailable);

    const sapisid = getSapisid();
    if (!sapisid) throw new SorterError(STRINGS.notSignedIn);

    const response = await fetch(`${location.origin}/youtubei/v1/${path}?key=${apiKey}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: await buildAuthorizationHeader(sapisid),
        "X-Origin": location.origin,
        "X-Goog-AuthUser": String(getYtConfig("SESSION_INDEX") ?? "0"),
      },
      // hl forced to English so relative dates ("3 years ago") parse reliably.
      body: JSON.stringify({ context: { ...context, client: { ...context.client, hl: "en" } }, ...payload }),
    });
    if (!response.ok) {
      const error = new SorterError(STRINGS.requestFailed(response.status));
      error.retryable = true;
      throw error;
    }
    return response.json();
  }

  // Retries rate limits (HTTP 429/5xx) and network drops with exponential
  // backoff: 2s, 4s, 8s, 16s. Sign-in and page-config errors fail fast.
  async function withRetry(operation) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await operation();
      } catch (error) {
        const retryable = !(error instanceof SorterError) || error.retryable === true;
        if (!retryable || attempt >= 4 || state.stopRequested) throw error;
        await delay(RETRY_DELAY_MS * 2 ** attempt);
      }
    }
  }

  // "wgYCCAA=" is the protobuf flag YouTube itself sends to include
  // unavailable (deleted/private) entries in the playlist listing.
  const SHOW_UNAVAILABLE_PARAMS = "wgYCCAA=";

  async function fetchAllPlaylistItems(playlistId, onProgress, includeUnavailable = false) {
    const items = [];
    const seenTokens = new Set();
    const browseBody = { browseId: `VL${playlistId}` };
    if (includeUnavailable) browseBody.params = SHOW_UNAVAILABLE_PARAMS;
    const firstResponse = await withRetry(() => innertubePost("browse", browseBody));
    // The header count includes unavailable (deleted/private) videos that the
    // item list omits; YouTube reports how many are hidden in an alert.
    const expectedCount = lib.extractVideoCount(firstResponse);
    const hiddenCount = lib.extractHiddenVideoCount(firstResponse);
    let page = lib.extractItemsAndContinuation(firstResponse);
    let lastPageSize = page.items.length;
    items.push(...page.items);
    onProgress(items.length);

    while (page.continuation && !seenTokens.has(page.continuation)) {
      seenTokens.add(page.continuation);
      const token = page.continuation;
      page = lib.extractItemsAndContinuation(await withRetry(() => innertubePost("browse", { continuation: token })));
      if (page.items.length === 0) break;
      lastPageSize = page.items.length;
      items.push(...page.items);
      onProgress(items.length);
    }
    return { items, expectedCount, hiddenCount, lastPageSize };
  }

  async function editPlaylist(playlistId, action) {
    const response = await innertubePost("browse/edit_playlist", { playlistId, actions: [action] });
    if (response.status !== "STATUS_SUCCEEDED") {
      const error = new SorterError(STRINGS.moveFailed);
      error.retryable = true;
      throw error;
    }
  }

  async function moveVideo(playlistId, move) {
    const action = { action: "ACTION_MOVE_VIDEO_AFTER", setVideoId: move.setVideoId };
    if (move.predecessorSetVideoId !== null) {
      action.movedSetVideoIdPredecessor = move.predecessorSetVideoId;
    }
    await editPlaylist(playlistId, action);
  }

  async function runSort(sortItems, ui) {
    const playlistId = currentPlaylistId();
    if (playlistId === null || state.running) return;

    state.running = true;
    state.stopRequested = false;
    ui.setRunning(true);
    try {
      const { items, expectedCount, hiddenCount, lastPageSize } = await fetchAllPlaylistItems(playlistId, (count) => {
        ui.setStatus(STRINGS.loadingPlaylist(count));
      });
      if (lib.isLoadIncomplete({ loadedCount: items.length, hiddenCount, expectedCount, lastPageSize })) {
        throw new SorterError(STRINGS.incompleteLoad(items.length + hiddenCount, expectedCount));
      }
      if (items.some((item) => item.setVideoId === null)) throw new SorterError(STRINGS.notEditable);

      const target = sortItems(items);
      const moves = lib.planMoves(
        items.map((item) => item.setVideoId),
        target.map((item) => item.setVideoId),
      );
      if (moves.length === 0) {
        ui.setStatus(STRINGS.alreadySorted);
        return;
      }

      for (let index = 0; index < moves.length; index++) {
        if (state.stopRequested) {
          ui.setStatus(STRINGS.stopped);
          setTimeout(() => location.reload(), RELOAD_DELAY_MS);
          return;
        }
        await withRetry(() => moveVideo(playlistId, moves[index]));
        ui.setStatus(STRINGS.moving(index + 1, moves.length));
        await delay(MOVE_DELAY_MS);
      }

      ui.setStatus(STRINGS.done);
      setTimeout(() => location.reload(), RELOAD_DELAY_MS);
    } catch (error) {
      console.error("[yt-playlist-duration-sorter]", error);
      ui.setStatus(error instanceof SorterError ? error.message : STRINGS.moveFailed);
    } finally {
      state.running = false;
      ui.setRunning(false);
    }
  }

  async function runRemoveUnavailable(ui) {
    const playlistId = currentPlaylistId();
    if (playlistId === null || state.running) return;

    state.running = true;
    state.stopRequested = false;
    ui.setRunning(true);
    try {
      ui.setStatus(STRINGS.checkingUnavailable);
      const { items } = await fetchAllPlaylistItems(playlistId, () => {}, true);
      const unavailable = items.filter((item) => item.lengthSeconds === null);
      if (unavailable.length === 0) {
        ui.setStatus(STRINGS.noUnavailable);
        return;
      }
      if (unavailable.some((item) => item.setVideoId === null)) throw new SorterError(STRINGS.notEditable);
      ui.setStatus(STRINGS.unavailableFound(unavailable.map((item) => item.title || item.videoId)));
      if (!window.confirm(STRINGS.confirmRemove(unavailable.length))) return;

      for (let index = 0; index < unavailable.length; index++) {
        if (state.stopRequested) break;
        await withRetry(() =>
          editPlaylist(playlistId, { action: "ACTION_REMOVE_VIDEO", setVideoId: unavailable[index].setVideoId }),
        );
        ui.setStatus(STRINGS.removing(index + 1, unavailable.length));
        await delay(MOVE_DELAY_MS);
      }

      ui.setStatus(STRINGS.removed(unavailable.length));
      setTimeout(() => location.reload(), RELOAD_DELAY_MS);
    } catch (error) {
      console.error("[yt-playlist-duration-sorter]", error);
      ui.setStatus(error instanceof SorterError ? error.message : STRINGS.moveFailed);
    } finally {
      state.running = false;
      ui.setRunning(false);
    }
  }

  function injectStyles() {
    const style = document.createElement("style");
    style.textContent = `
      .ytpds-panel {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2400;
        width: 232px;
        padding: 12px 14px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        border-radius: 12px;
        background: rgba(15, 15, 15, 0.95);
        color: #fff;
        font: 500 13px/1.4 Roboto, Arial, sans-serif;
        box-shadow: 0 4px 24px rgba(0, 0, 0, 0.4);
      }
      .ytpds-title {
        margin-bottom: 8px;
        font-size: 14px;
        font-weight: 700;
      }
      .ytpds-buttons {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      .ytpds-button {
        padding: 6px 8px;
        border: none;
        border-radius: 8px;
        background: #3ea6ff;
        color: #0f0f0f;
        font: inherit;
        cursor: pointer;
      }
      .ytpds-button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .ytpds-remove {
        width: 100%;
        margin-top: 8px;
        background: #f9ab00;
      }
      .ytpds-stop {
        display: none;
        width: 100%;
        margin-top: 8px;
        background: #f28b82;
      }
      .ytpds-panel[data-running="true"] .ytpds-stop {
        display: block;
      }
      .ytpds-status {
        min-height: 18px;
        margin-top: 8px;
        color: #aaa;
        font-weight: 400;
      }
    `;
    document.head.appendChild(style);
  }

  function buildPanel() {
    const panel = document.createElement("div");
    panel.className = "ytpds-panel";
    panel.hidden = true;

    const title = document.createElement("div");
    title.className = "ytpds-title";
    title.textContent = STRINGS.panelTitle;

    const buttons = document.createElement("div");
    buttons.className = "ytpds-buttons";

    const sorters = [
      [STRINGS.shortestFirst, (items) => lib.sortByDuration(items, "asc")],
      [STRINGS.longestFirst, (items) => lib.sortByDuration(items, "desc")],
      [STRINGS.mostWatchedFirst, (items) => lib.sortByWatched(items)],
      [STRINGS.byChannel, (items) => lib.sortByChannelRecency(items)],
    ];
    const sortButtons = sorters.map(([text, sortItems]) => {
      const button = document.createElement("button");
      button.className = "ytpds-button";
      button.textContent = text;
      button.addEventListener("click", () => runSort(sortItems, ui));
      return button;
    });

    const removeButton = document.createElement("button");
    removeButton.className = "ytpds-button ytpds-remove";
    removeButton.textContent = STRINGS.removeUnavailable;

    const stopButton = document.createElement("button");
    stopButton.className = "ytpds-button ytpds-stop";
    stopButton.textContent = STRINGS.stop;

    const status = document.createElement("div");
    status.className = "ytpds-status";

    buttons.append(...sortButtons);
    panel.append(title, buttons, removeButton, stopButton, status);
    document.body.appendChild(panel);

    const ui = {
      setStatus(text) {
        status.textContent = text;
      },
      setRunning(running) {
        panel.dataset.running = String(running);
        for (const button of sortButtons) button.disabled = running;
        removeButton.disabled = running;
      },
      updateVisibility() {
        panel.hidden = currentPlaylistId() === null;
        if (panel.hidden) status.textContent = "";
      },
    };

    removeButton.addEventListener("click", () => runRemoveUnavailable(ui));
    stopButton.addEventListener("click", () => {
      state.stopRequested = true;
    });

    return ui;
  }

  function start() {
    injectStyles();
    const ui = buildPanel();
    ui.updateVisibility();
    window.addEventListener("yt-navigate-finish", () => ui.updateVisibility());
  }

  if (document.body) {
    start();
    return;
  }
  document.addEventListener("DOMContentLoaded", start, { once: true });
})();
