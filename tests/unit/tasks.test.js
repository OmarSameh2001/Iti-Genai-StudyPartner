import test from "node:test";
import assert from "node:assert/strict";
import { overallScore, percent, repairTask, taskCountError, taskStyleError, topicStats } from "../../js/logic.js";

test("overall score weighs every answered question the same", () => {
  const questions = [
    { id: "a", topic: "DNS" },
    { id: "b", topic: "TCP" },
    { id: "c", topic: "TCP" },
  ];
  const attempts = [
    { questionId: "a", score: 1, createdAt: 1 },
    { questionId: "b", score: 0, createdAt: 1 },
    { questionId: "c", score: 0.5, createdAt: 1 },
  ];
  assert.equal(overallScore(topicStats(questions, attempts)), 0.5);
});

test("overall score is null when nothing is graded", () => {
  assert.equal(overallScore([]), null);
  const stats = topicStats([{ id: "a", topic: "DNS" }], [{ questionId: "a", score: null, createdAt: 1 }]);
  assert.equal(overallScore(stats), null);
});

test("percent rounds to a whole number", () => {
  assert.equal(percent(0), "0%");
  assert.equal(percent(2 / 3), "67%");
  assert.equal(percent(1), "100%");
});

test("a weak topic is never shown as the pass mark", () => {
  const questions = Array.from({ length: 56 }, (_, index) => ({ id: index, topic: "DNS" }));
  const attempts = questions.map(({ id }) => ({ questionId: id, score: id < 39 ? 1 : 0, createdAt: 1 }));
  const [stat] = topicStats(questions, attempts);
  assert.equal(stat.weak, true);
  assert.equal(percent(stat.average), "69%");
  assert.equal(percent(0.7), "70%");
});

test("takes 1 to 5 tasks", () => {
  for (const count of ["1", "3", "5"]) assert.equal(taskCountError(count), null);
  for (const count of ["0", "6", "1.5", "", "two"]) assert.equal(taskCountError(count), "Choose 1 to 5 tasks.");
});

const GOOD = {
  topic: "Routing tables",
  instructions: "Explain how a router picks the next hop. Use 10.0.0.0/24 as an example.",
  checklist: ["Names the routing table", "Mentions the longest prefix"],
};

// As the real model answered: a checklist inside the instructions, a sentence as the topic.
const BAD = {
  topic: "Understanding how routers forward packets between different networks.",
  instructions:
    "Explain how a router forwards a packet. ### Checklist for a Good Answer: - [ ] Mentions the routing table - [ ] Mentions the next hop",
  checklist: ["Mentions the routing table", "Mentions the next hop"],
};

test("a plain short task keeps the style rules", () => {
  assert.equal(taskStyleError(GOOD), null);
  assert.equal(taskStyleError({ ...GOOD, topic: "C# classes", instructions: "Compare C# and Java - briefly." }), null);
});

test("markdown, long text and odd topics are asked for again", () => {
  const rejected = [
    [{ instructions: BAD.instructions }, /must not contain a list or a heading/],
    [{ instructions: "Do this:\n# Steps\nExplain it." }, /must not contain a list or a heading/],
    [{ instructions: "Do this:\n- explain it" }, /must not contain a list or a heading/],
    [{ instructions: "Do this:\n2. explain it" }, /must not contain a list or a heading/],
    [{ instructions: "Explain it. [x] Done" }, /must not contain a list or a heading/],
    [{ instructions: "Explain it using the Checklist below." }, /must not mention a checklist/],
    [{ instructions: "word ".repeat(81) }, /too long/],
    [{ topic: "a".repeat(51) }, /too long/],
    [{ topic: "Routing." }, /full stop/],
    [{ topic: "10.0.0.0/24" }, /must be words/],
    [{ checklist: ["Fine", "a".repeat(161)] }, /short sentence/],
  ];
  for (const [change, message] of rejected) assert.match(taskStyleError({ ...GOOD, ...change }), message);
});

test("repairs the real bad reply", () => {
  const repaired = repairTask(BAD);
  assert.deepEqual(repaired, {
    topic: "Understanding how routers forward packets between",
    instructions: "Explain how a router forwards a packet.",
    checklist: BAD.checklist,
  });
  assert.equal(taskStyleError(repaired), null);
});

test("repair ends instructions at a sentence and strips marks", () => {
  const long = `**Explain** \`DNS\`. ${"This sentence is padding. ".repeat(30)}`;
  const repaired = repairTask({ ...GOOD, instructions: long, checklist: ["- [ ] One", "**Two**"] });
  assert.ok(repaired.instructions.startsWith("Explain DNS. This sentence"));
  assert.ok(repaired.instructions.length <= 400 && repaired.instructions.endsWith("padding."));
  assert.deepEqual(repaired.checklist, ["One", "Two"]);
  assert.equal(taskStyleError(repaired), null);
});

// As the real model answered when the prompt spelled out the format.
test("the format rules written back are not a task, and cannot be repaired into one", () => {
  for (const change of [
    { instructions: "one to three plain sentences, no lists, no headings." },
    { instructions: "1-5 words, plain sentences, no lists or headings." },
    { topic: "(1 to 5 words)" },
    { checklist: ["One to three sentences", "No lists or headings"] },
  ]) {
    assert.match(taskStyleError({ ...GOOD, ...change }), /real task/);
    assert.equal(repairTask({ ...GOOD, ...change }), null);
  }
});

test("repair gives up when nothing usable is left", () => {
  assert.equal(repairTask({ ...GOOD, instructions: "- [ ] Only a list\n- [ ] here" }), null);
  assert.equal(repairTask({ ...GOOD, topic: "123." }), null);
});
