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

  function toPlaylistItem(renderer) {
    const lengthSeconds = renderer.lengthSeconds == null ? null : Number(renderer.lengthSeconds);
    return {
      videoId: renderer.videoId ?? null,
      setVideoId: renderer.setVideoId ?? null,
      lengthSeconds: Number.isFinite(lengthSeconds) ? lengthSeconds : null,
      title: renderer.title?.runs?.[0]?.text ?? "",
    };
  }

  function extractItemsAndContinuation(response) {
    const items = collectByKey(response, "playlistVideoRenderer")
      .map(toPlaylistItem)
      .filter((item) => item.videoId !== null);
    const continuation =
      collectByKey(response, "continuationItemRenderer")
        .map((renderer) => renderer?.continuationEndpoint?.continuationCommand?.token)
        .find((token) => typeof token === "string") ?? null;
    return { items, continuation };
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

  return { collectByKey, extractItemsAndContinuation, sortByDuration, planMoves };
});
