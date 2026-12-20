const test = require("node:test");
const assert = require("node:assert/strict");

const lib = require("../src/lib.js");

function item(setVideoId, lengthSeconds, videoId = `video-${setVideoId}`) {
  return { videoId, setVideoId, lengthSeconds, title: `Title ${setVideoId}` };
}

function applyMoves(currentIds, moves) {
  const order = [...currentIds];
  for (const move of moves) {
    order.splice(order.indexOf(move.setVideoId), 1);
    if (move.predecessorSetVideoId === null) {
      order.unshift(move.setVideoId);
      continue;
    }
    order.splice(order.indexOf(move.predecessorSetVideoId) + 1, 0, move.setVideoId);
  }
  return order;
}

test("sortByDuration orders shortest first ascending", () => {
  const items = [item("a", 300), item("b", 60), item("c", 120)];
  const sorted = lib.sortByDuration(items, "asc");
  assert.deepEqual(sorted.map((entry) => entry.setVideoId), ["b", "c", "a"]);
});

test("sortByDuration orders longest first descending", () => {
  const items = [item("a", 300), item("b", 60), item("c", 120)];
  const sorted = lib.sortByDuration(items, "desc");
  assert.deepEqual(sorted.map((entry) => entry.setVideoId), ["a", "c", "b"]);
});

test("sortByDuration keeps unknown durations at the end in both directions", () => {
  const items = [item("a", null), item("b", 60), item("c", null), item("d", 10)];
  assert.deepEqual(lib.sortByDuration(items, "asc").map((entry) => entry.setVideoId), ["d", "b", "a", "c"]);
  assert.deepEqual(lib.sortByDuration(items, "desc").map((entry) => entry.setVideoId), ["b", "d", "a", "c"]);
});

test("sortByDuration is stable for equal durations", () => {
  const items = [item("a", 60), item("b", 60), item("c", 60)];
  assert.deepEqual(lib.sortByDuration(items, "asc").map((entry) => entry.setVideoId), ["a", "b", "c"]);
});

test("sortByDuration does not mutate its input", () => {
  const items = [item("a", 300), item("b", 60)];
  lib.sortByDuration(items, "asc");
  assert.deepEqual(items.map((entry) => entry.setVideoId), ["a", "b"]);
});

test("planMoves returns no moves for an already sorted playlist", () => {
  assert.deepEqual(lib.planMoves(["a", "b", "c"], ["a", "b", "c"]), []);
});

test("planMoves skips items already in position", () => {
  const moves = lib.planMoves(["a", "c", "b", "d"], ["a", "b", "c", "d"]);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0], { setVideoId: "b", predecessorSetVideoId: "a" });
});

test("planMoves moves the first target item to the top without a predecessor", () => {
  const moves = lib.planMoves(["a", "b"], ["b", "a"]);
  assert.deepEqual(moves, [{ setVideoId: "b", predecessorSetVideoId: null }]);
});

test("planMoves produces a sequence that reaches the target order", () => {
  const current = ["a", "b", "c", "d", "e", "f"];
  const target = ["f", "d", "b", "e", "a", "c"];
  const moves = lib.planMoves(current, target);
  assert.deepEqual(applyMoves(current, moves), target);
});

test("planMoves handles a fully reversed playlist", () => {
  const current = ["a", "b", "c", "d", "e"];
  const target = [...current].reverse();
  assert.deepEqual(applyMoves(current, lib.planMoves(current, target)), target);
});

test("extractItemsAndContinuation collects nested renderers and the continuation token", () => {
  const response = {
    contents: {
      wrapper: [
        { playlistVideoRenderer: { videoId: "v1", setVideoId: "s1", lengthSeconds: "61", title: { runs: [{ text: "One" }] } } },
        { playlistVideoRenderer: { videoId: "v2", setVideoId: "s2" } },
        { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "next-token" } } } },
      ],
    },
  };
  const { items, continuation } = lib.extractItemsAndContinuation(response);
  assert.equal(continuation, "next-token");
  assert.deepEqual(items, [
    { videoId: "v1", setVideoId: "s1", lengthSeconds: 61, title: "One" },
    { videoId: "v2", setVideoId: "s2", lengthSeconds: null, title: "" },
  ]);
});

test("extractItemsAndContinuation returns null continuation on the last page", () => {
  const response = {
    onResponseReceivedActions: [
      {
        appendContinuationItemsAction: {
          continuationItems: [
            { playlistVideoRenderer: { videoId: "v3", setVideoId: "s3", lengthSeconds: "5" } },
          ],
        },
      },
    ],
  };
  const { items, continuation } = lib.extractItemsAndContinuation(response);
  assert.equal(continuation, null);
  assert.equal(items.length, 1);
  assert.equal(items[0].lengthSeconds, 5);
});

test("extractItemsAndContinuation finds tokens wrapped in commandExecutorCommand", () => {
  const response = {
    contents: [
      {
        continuationItemRenderer: {
          continuationEndpoint: {
            commandExecutorCommand: {
              commands: [
                { signalServiceEndpoint: { signal: "GET_UNSEEN_NOTIFICATION_COUNT" } },
                { continuationCommand: { token: "wrapped-token", request: "CONTINUATION_REQUEST_TYPE_BROWSE" } },
              ],
            },
          },
        },
      },
    ],
  };
  assert.equal(lib.extractItemsAndContinuation(response).continuation, "wrapped-token");
});

test("extractVideoCount reads the count from numVideosText runs", () => {
  const response = {
    header: { playlistHeaderRenderer: { numVideosText: { runs: [{ text: "600" }, { text: " videos" }] } } },
  };
  assert.equal(lib.extractVideoCount(response), 600);
});

test("extractVideoCount handles simpleText with thousands separators", () => {
  const response = {
    metadata: { videoCountText: { simpleText: "1,234 videos" } },
  };
  assert.equal(lib.extractVideoCount(response), 1234);
});

test("extractVideoCount returns null when no count is present", () => {
  assert.equal(lib.extractVideoCount({ contents: [] }), null);
});

test("extractHiddenVideoCount reads the unavailable-videos alert", () => {
  const response = {
    alerts: [
      {
        alertWithButtonRenderer: {
          type: "ALERT_TYPE_INFO",
          text: { runs: [{ text: "3 unavailable videos are hidden" }] },
        },
      },
    ],
  };
  assert.equal(lib.extractHiddenVideoCount(response), 3);
});

test("extractHiddenVideoCount handles simpleText alerts and sums multiple alerts", () => {
  const response = {
    alerts: [
      { alertRenderer: { text: { simpleText: "2 unavailable videos are hidden" } } },
      { alertWithButtonRenderer: { text: { runs: [{ text: "1 private video is hidden" }] } } },
    ],
  };
  assert.equal(lib.extractHiddenVideoCount(response), 3);
});

test("extractHiddenVideoCount returns zero without alerts", () => {
  assert.equal(lib.extractHiddenVideoCount({ contents: [] }), 0);
});

test("isLoadIncomplete accepts a short last page with unreported hidden videos", () => {
  // 618 declared, 615 loaded, no hidden-videos alert, genuine end (15-item page).
  assert.equal(
    lib.isLoadIncomplete({ loadedCount: 615, hiddenCount: 0, expectedCount: 618, lastPageSize: 15 }),
    false,
  );
});

test("isLoadIncomplete accepts when hidden videos account for the gap", () => {
  assert.equal(
    lib.isLoadIncomplete({ loadedCount: 615, hiddenCount: 3, expectedCount: 618, lastPageSize: 100 }),
    false,
  );
});

test("isLoadIncomplete rejects a shortfall ending on a full page", () => {
  assert.equal(
    lib.isLoadIncomplete({ loadedCount: 600, hiddenCount: 0, expectedCount: 618, lastPageSize: 100 }),
    true,
  );
  assert.equal(
    lib.isLoadIncomplete({ loadedCount: 100, hiddenCount: 0, expectedCount: 618, lastPageSize: 100 }),
    true,
  );
});

test("isLoadIncomplete rejects an empty load of a non-empty playlist", () => {
  assert.equal(
    lib.isLoadIncomplete({ loadedCount: 0, hiddenCount: 0, expectedCount: 618, lastPageSize: 0 }),
    true,
  );
});

test("isLoadIncomplete accepts when the declared count is unknown", () => {
  assert.equal(
    lib.isLoadIncomplete({ loadedCount: 100, hiddenCount: 0, expectedCount: null, lastPageSize: 100 }),
    false,
  );
});

test("extractItemsAndContinuation drops renderers without a videoId", () => {
  const response = {
    contents: [{ playlistVideoRenderer: { setVideoId: "s1" } }],
  };
  assert.deepEqual(lib.extractItemsAndContinuation(response).items, []);
});
