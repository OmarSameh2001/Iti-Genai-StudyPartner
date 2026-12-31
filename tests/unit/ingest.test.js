import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkPages, chunkPagesInSlices } from "../../js/logic.js";

const words = (count) => Array.from({ length: count }, (_, i) => `word${i % 97}`).join(" ");

test("chunking in slices gives exactly the chunks of chunkPages, and pauses", async () => {
  const inputs = [
    [{ page: null, text: words(5000) }],
    [{ page: 1, text: words(700) }, { page: 2, text: "   " }, { page: 3, text: "x".repeat(9000) }],
    [{ page: 1, text: "شبكة ".repeat(2000) + "😀".repeat(1500) + " 12 34 !?".repeat(300) }],
    [],
  ];
  for (const pages of inputs) {
    for (const options of [{}, { size: 20, overlap: 5 }]) {
      let pauses = 0;
      const sliced = await chunkPagesInSlices(pages, { ...options, sliceMs: 0, pause: async () => (pauses += 1) });
      assert.deepEqual(sliced, chunkPages(pages, options));
      assert.equal(pauses, sliced.length);
    }
  }
});

test("chunking stops when the pause throws", async () => {
  const stop = new Error("cancelled");
  const pause = () => Promise.reject(stop);
  await assert.rejects(chunkPagesInSlices([{ page: null, text: words(5000) }], { sliceMs: 0, pause }), stop);
});
