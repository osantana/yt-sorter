(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.YTPlaylistDurationSorter = api;
})(globalThis, function () {
  "use strict";

  function collectByKey(node, key, results = []) {
    if (node === null || typeof node !== "object") return results;
    if (Array.isArray(node)) {
      for (const entry of node) collectByKey(entry, key, results);
      return results;
    }
    for (const [childKey, childValue] of Object.entries(node)) {
      if (childKey === key) {
        results.push(childValue);
        continue;
      }
      collectByKey(childValue, key, results);
    }
    return results;
  }

  // Approximate: months as 30 days, years as 365. Only relative ranking
  // matters, so coarse granularity ("2 years ago") is fine.
  const AGE_UNIT_SECONDS = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2592000,
    year: 31536000,
  };

  function parseRelativeAge(text) {
    const match = text.match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/);
    if (match === null) return null;
    return Number(match[1]) * AGE_UNIT_SECONDS[match[2]];
  }

  function toPlaylistItem(renderer) {
    const lengthSeconds = renderer.lengthSeconds == null ? null : Number(renderer.lengthSeconds);
    const percentWatched =
      collectByKey(renderer, "percentDurationWatched").map(Number).find(Number.isFinite) ?? 0;
    const timeText = [
      ...(renderer.videoInfo?.runs ?? []).map((run) => run.text),
      renderer.publishedTimeText?.simpleText ?? "",
    ].join(" ");
    return {
      videoId: renderer.videoId ?? null,
      setVideoId: renderer.setVideoId ?? null,
      lengthSeconds: Number.isFinite(lengthSeconds) ? lengthSeconds : null,
      percentWatched,
      ageSeconds: parseRelativeAge(timeText),
      title: renderer.title?.runs?.[0]?.text ?? "",
      channel: renderer.shortBylineText?.runs?.[0]?.text ?? "",
    };
  }

  function extractItemsAndContinuation(response) {
    const items = collectByKey(response, "playlistVideoRenderer")
      .map(toPlaylistItem)
      .filter((item) => item.videoId !== null);
    // The token may sit directly under continuationEndpoint.continuationCommand
    // or be wrapped in commandExecutorCommand.commands[], so search recursively.
    const continuation =
      collectByKey(response, "continuationItemRenderer")
        .flatMap((renderer) => collectByKey(renderer, "continuationCommand"))
        .map((command) => command?.token)
        .find((token) => typeof token === "string") ?? null;
    return { items, continuation };
  }

  function firstInteger(textObject) {
    const text = textObject?.simpleText ?? (textObject?.runs ?? []).map((run) => run.text).join("");
    const match = text.replace(/[.,\s]/g, "").match(/\d+/);
    if (match) return Number(match[0]);
    return null;
  }

  function extractVideoCount(response) {
    const candidates = [
      ...collectByKey(response, "numVideosText"),
      ...collectByKey(response, "videoCountText"),
    ];
    for (const candidate of candidates) {
      const count = firstInteger(candidate);
      if (count !== null) return count;
    }
    return null;
  }

  function extractHiddenVideoCount(response) {
    const alerts = [
      ...collectByKey(response, "alertRenderer"),
      ...collectByKey(response, "alertWithButtonRenderer"),
    ];
    let hidden = 0;
    for (const alert of alerts) {
      const count = firstInteger(alert?.text);
      if (count !== null) hidden += count;
    }
    return hidden;
  }

  // Playlist pages always hold FULL_PAGE_SIZE items except the last one. A
  // pagination failure therefore always stops right after a full page, while
  // a genuine end of list is reached on a short page — any count gap left at
  // that point can only be unavailable videos the header count includes.
  const FULL_PAGE_SIZE = 100;

  function isLoadIncomplete(summary) {
    const { loadedCount, hiddenCount, expectedCount, lastPageSize } = summary;
    if (expectedCount === null) return false;
    if (loadedCount === 0) return expectedCount > 0;
    if (loadedCount + hiddenCount >= expectedCount) return false;
    return lastPageSize === FULL_PAGE_SIZE;
  }

  function sortByDuration(items, direction) {
    const sorted = [...items];
    sorted.sort((a, b) => {
      const aUnknown = a.lengthSeconds === null;
      const bUnknown = b.lengthSeconds === null;
      if (aUnknown && bUnknown) return 0;
      if (aUnknown) return 1;
      if (bUnknown) return -1;
      if (direction === "desc") return b.lengthSeconds - a.lengthSeconds;
      return a.lengthSeconds - b.lengthSeconds;
    });
    return sorted;
  }

  function sortByWatched(items) {
    const sorted = [...items];
    sorted.sort((a, b) => b.percentWatched - a.percentWatched);
    return sorted;
  }

  function sortByChannel(items) {
    const sorted = [...items];
    sorted.sort((a, b) => a.channel.localeCompare(b.channel, undefined, { sensitivity: "base" }));
    return sorted;
  }

  // Groups videos by channel, channels with the most recently published video
  // first, newest first inside each group. Unknown ages go last.
  function sortByChannelRecency(items) {
    const newestByChannel = new Map();
    for (const entry of items) {
      const age = entry.ageSeconds ?? Infinity;
      const current = newestByChannel.get(entry.channel);
      if (current === undefined || age < current) newestByChannel.set(entry.channel, age);
    }
    const sorted = [...items];
    sorted.sort((a, b) => {
      const aChannelAge = newestByChannel.get(a.channel);
      const bChannelAge = newestByChannel.get(b.channel);
      if (aChannelAge !== bChannelAge) return aChannelAge < bChannelAge ? -1 : 1;
      if (a.channel !== b.channel) return a.channel.localeCompare(b.channel);
      const aAge = a.ageSeconds ?? Infinity;
      const bAge = b.ageSeconds ?? Infinity;
      if (aAge !== bAge) return aAge < bAge ? -1 : 1;
      return 0;
    });
    return sorted;
  }

  function planMoves(currentIds, targetIds) {
    const current = [...currentIds];
    const moves = [];
    for (let position = 0; position < targetIds.length; position++) {
      const id = targetIds[position];
      if (current[position] === id) continue;
      const from = current.indexOf(id, position);
      current.splice(from, 1);
      current.splice(position, 0, id);
      moves.push({
        setVideoId: id,
        predecessorSetVideoId: position === 0 ? null : targetIds[position - 1],
      });
    }
    return moves;
  }

  return {
    collectByKey,
    extractItemsAndContinuation,
    extractVideoCount,
    extractHiddenVideoCount,
    isLoadIncomplete,
    sortByDuration,
    sortByWatched,
    sortByChannel,
    sortByChannelRecency,
    parseRelativeAge,
    planMoves,
  };
});
