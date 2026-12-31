import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chunkPages,
  cleanQuestion,
  cleanTask,
  cosineSimilarity,
  DIFFICULTIES,
  estimateTokens,
  fileError,
  fileType,
  fitChunks,
  gradeChoice,
  gradeError,
  gradeSchema,
  MAX_FILE_BYTES,
  normalizeUsername,
  ollamaUrlError,
  parseRoute,
  passwordError,
  pickSources,
  QUESTION_TYPES,
  questionError,
  questionSchema,
  quizFormError,
  scoreHistory,
  sourceLabel,
  subjectNameError,
  taskError,
  taskSchema,
  topChunks,
  topicStats,
  usernameError,
} from "../../js/logic.js";

const bytes = (text) => new TextEncoder().encode(text);

test("parseRoute: only login and register are open", () => {
  assert.deepEqual(parseRoute("#/login"), { name: "login", params: {}, open: true });
  assert.deepEqual(parseRoute("#/register"), { name: "register", params: {}, open: true });
  for (const hash of ["", "#", "#/", "#/subjects/1", "#/nonsense", "#/login/extra"]) {
    assert.equal(parseRoute(hash).open, false, hash);
  }
});

test("parseRoute: subjects list and subject page", () => {
  for (const hash of ["", "#", "#/"]) assert.equal(parseRoute(hash).name, "subjects");
  const page = { name: "subject", params: { id: "a-1", tab: "material" }, open: false };
  assert.deepEqual(parseRoute("#/subjects/a-1"), page);
  assert.deepEqual(parseRoute("#/subjects/a-1/"), page);
  assert.deepEqual(parseRoute("#/subjects/a-1/material"), page);
});

test("parseRoute: anything else is not found", () => {
  const unknown = [
    "#/subjects",
    "#/subjects//material",
    "#/subjects/a/quizzes",
    "#/subjects/a/material/x",
    "#/quizzes",
    "#/quizzes/q/x",
    "#/x",
  ];
  for (const hash of unknown) {
    assert.equal(parseRoute(hash).name, "not-found", hash);
  }
});

test("usernames ignore case and surrounding spaces", () => {
  assert.equal(normalizeUsername("  Omar "), "omar");
});

test("usernameError", () => {
  for (const ok of ["omar", "a.b", "user_1", "x-y", "عمر", "a".repeat(30)]) assert.equal(usernameError(ok), null, ok);
  assert.match(usernameError("   "), /Enter a username/);
  for (const bad of ["ab", "a".repeat(31), "two words", "a@b.c"]) assert.match(usernameError(bad), /3 to 30/, bad);
});

test("passwordError", () => {
  assert.match(passwordError(""), /Enter a password/);
  assert.match(passwordError("1234567"), /at least 8/);
  assert.equal(passwordError("12345678"), null);
});

test("subjectNameError", () => {
  assert.match(subjectNameError("  "), /Enter a name/);
  assert.match(subjectNameError("a".repeat(81)), /at most 80/);
  assert.equal(subjectNameError(` ${"a".repeat(80)} `), null);
});

test("fileType reads the last extension, in any case", () => {
  assert.equal(fileType("notes.md"), "md");
  assert.equal(fileType("Week.1.PDF"), "pdf");
  assert.equal(fileType("Lecture 1..pdf"), "pdf");
  for (const bad of ["run.exe", "notes.pdf.exe", "pdf", ".md", "notes."]) assert.equal(fileType(bad), null, bad);
});

test("fileError: type and size limits", () => {
  const head = bytes("hello");
  assert.equal(fileError({ name: "a.txt", size: MAX_FILE_BYTES, head }), null);
  assert.match(fileError({ name: "a.txt", size: MAX_FILE_BYTES + 1, head }), /20 MB/);
  assert.match(fileError({ name: "a.txt", size: 0, head: bytes("") }), /empty/);
  assert.match(fileError({ name: "a.png", size: 5, head }), /Only PDF, TXT and MD/);
});

test("fileError: a .pdf must look like a PDF", () => {
  assert.equal(fileError({ name: "a.pdf", size: 9, head: bytes("%PDF-1.7\n") }), null);
  assert.match(fileError({ name: "a.pdf", size: 5, head: bytes("hello") }), /not a valid PDF/);
});

test("parseRoute: subject tabs and the quiz page", () => {
  for (const tab of ["material", "ask", "quiz", "tasks", "progress"]) {
    assert.deepEqual(parseRoute(`#/subjects/a/${tab}`), { name: "subject", params: { id: "a", tab }, open: false });
  }
  assert.deepEqual(parseRoute("#/quizzes/q-1"), { name: "quiz", params: { id: "q-1" }, open: false });
});

test("estimateTokens: a token for each digit, its space and each punctuation mark", () => {
  assert.equal(estimateTokens("1234"), 4);
  assert.equal(estimateTokens("١٢٣"), 3);
  assert.equal(estimateTokens("1 2 3"), 5);
  assert.equal(estimateTokens(".,;:"), 4);
  assert.equal(estimateTokens("ab cd"), 2);
});

test("estimateTokens: ASCII and other characters count differently, rounded up", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
  assert.equal(estimateTokens("ببب"), 2);
  assert.equal(estimateTokens("بببب"), 3);
  assert.equal(estimateTokens("abcdببب"), 3);
  assert.equal(estimateTokens("😀😀😀"), 2); // characters, not UTF-16 units
});

const words = (count, word = "abc") => Array.from({ length: count }, (_, i) => `${word}${i}`).join(" ");

test("chunkPages: nothing from empty pages", () => {
  assert.deepEqual(chunkPages([]), []);
  assert.deepEqual(chunkPages([{ page: 1, text: "" }, { page: 2, text: " \n\t " }]), []);
});

test("chunkPages: short pages stay whole and are never joined", () => {
  const pages = [
    { page: 1, text: "  First page.\n\nSecond line. " },
    { page: 2, text: "Other." },
  ];
  assert.deepEqual(chunkPages(pages), [
    { page: 1, text: "First page.\n\nSecond line." },
    { page: 2, text: "Other." },
  ]);
  assert.equal(chunkPages([{ page: null, text: "plain text" }])[0].page, null);
});

test("chunkPages: a text of exactly the size is one chunk", () => {
  const text = "abc ".repeat(9) + "abcd"; // 40 characters
  assert.deepEqual(chunkPages([{ page: 1, text }], { size: 10, overlap: 2 }), [{ page: 1, text }]);
  assert.equal(chunkPages([{ page: 1, text: `${text}e f` }], { size: 10, overlap: 2 }).length, 2);
});

for (const [language, word] of [["English", "word"], ["Arabic", "كلمة"]]) {
  test(`chunkPages: ${language} chunks fit, split at spaces and overlap`, () => {
    const text = words(300, word);
    const chunks = chunkPages([{ page: 3, text }], { size: 40, overlap: 10 }).map((chunk) => chunk.text);
    assert.ok(chunks.length > 2);
    const all = text.split(" ");
    let reached = 0;
    for (const [i, chunk] of chunks.entries()) {
      assert.ok(estimateTokens(chunk) <= 40, `chunk ${i}`);
      const own = chunk.split(" ");
      const start = all.indexOf(own[0]);
      assert.deepEqual(all.slice(start, start + own.length), own, "whole words, in order");
      if (i > 0) {
        assert.ok(start < reached, "overlaps the previous chunk");
        assert.ok(estimateTokens(all.slice(start, reached).join(" ")) <= 10, "by no more than asked");
      }
      assert.ok(start + own.length > reached, "adds something new");
      reached = start + own.length;
    }
    assert.equal(reached, all.length);
  });
}

test("chunkPages: a word longer than a chunk is cut, keeping every character", () => {
  for (const huge of ["x".repeat(1000), "ب".repeat(1000), "😀".repeat(500)]) {
    const chunks = chunkPages([{ page: 1, text: huge }], { size: 20, overlap: 0 });
    assert.ok(chunks.every((chunk) => chunk.text && estimateTokens(chunk.text) <= 20));
    assert.equal(chunks.map((chunk) => chunk.text).join(""), huge);
  }
});

test("chunkPages: ends even when overlap is not smaller than the size", () => {
  const chunks = chunkPages([{ page: 1, text: words(50) }], { size: 5, overlap: 100 });
  assert.ok(chunks.length > 1 && chunks.length <= 50);
  assert.ok(chunks.at(-1).text.endsWith("abc49"));
});

test("chunkPages: no chunk is only a repeat before a long word", () => {
  const chunks = chunkPages([{ page: 1, text: `aaa bbb ccc ${"x".repeat(40)} ddd` }], { size: 10, overlap: 3 });
  assert.deepEqual(
    chunks.map((chunk) => chunk.text),
    ["aaa bbb ccc", "x".repeat(40), `${"x".repeat(12)} ddd`],
  );
});

/** Characters that are all different, so each chunk can be found again. */
const unspaced = (first, count) => Array.from({ length: count }, (_, i) => String.fromCodePoint(first + i)).join("");

for (const [name, text] of [
  ["Chinese", unspaced(0x4e00, 1000)],
  ["emoji", unspaced(0x1f300, 500)],
  ["a long run after words", `${words(20)} ${unspaced(0x4e00, 600)} ${words(20, "z")}`],
  ["runs longer than the overlap", [0, 1, 2, 3, 4].map((i) => unspaced(0x4e00 + i * 100, 100)).join("\n")],
]) {
  test(`chunkPages: ${name} overlaps like other text`, () => {
    const chunks = chunkPages([{ page: 1, text }], { size: 100, overlap: 20 }).map((chunk) => chunk.text);
    assert.ok(chunks.length > 2);
    let start = 0;
    let end = 0;
    for (const [i, chunk] of chunks.entries()) {
      assert.ok(chunk.isWellFormed() && estimateTokens(chunk) <= 100, `chunk ${i}`);
      const at = text.indexOf(chunk, i ? start + 1 : 0);
      assert.ok(at >= 0 && at + chunk.length > end, `chunk ${i} moves on`);
      if (i > 0) {
        assert.ok(at < end, `chunk ${i} overlaps`);
        assert.ok(estimateTokens(text.slice(at, end)) <= 20, `chunk ${i} overlap size`);
      }
      start = at;
      end = at + chunk.length;
    }
    assert.equal(end, text.length);
  });
}

test("cosineSimilarity", () => {
  assert.equal(cosineSimilarity([1, 0], [2, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
  assert.equal(cosineSimilarity([1], [1, 0]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity(new Float32Array([3, 4]), [3, 4]), 1);
});

test("topChunks: best first, with scores, ties in their own order", () => {
  const chunks = [
    { id: "far", vector: [0, 1] },
    { id: "a", vector: [1, 0] },
    { id: "b", vector: [2, 0] },
  ];
  const top = topChunks([1, 0], chunks, 2);
  assert.deepEqual(
    top.map(({ id, score }) => [id, score]),
    [["a", 1], ["b", 1]],
  );
  assert.equal(chunks[1].score, undefined);
  assert.equal(topChunks([1, 0], chunks).length, 3);
  assert.deepEqual(topChunks([1, 0], []), []);
});

test("fitChunks: the longest prefix that fits, and always something", () => {
  const chunks = [{ text: "aaaa" }, { text: "bbbb" }, { text: "cccccccc" }, { text: "d" }];
  assert.deepEqual(fitChunks(chunks, 2), chunks.slice(0, 2));
  assert.deepEqual(fitChunks(chunks, 3), chunks.slice(0, 2)); // does not skip on to "d"
  assert.deepEqual(fitChunks(chunks, 5), chunks);
  assert.deepEqual(fitChunks([{ id: 1, text: "abcdefghij" }, chunks[0]], 2), [{ id: 1, text: "abcdefgh" }]);
  assert.deepEqual(fitChunks([], 100), []);
});

test("sourceLabel", () => {
  assert.equal(sourceLabel({ filename: "notes.pdf", page: 3 }), "notes.pdf, page 3");
  assert.equal(sourceLabel({ filename: "notes.txt", page: null }), "notes.txt");
});

test("question types and difficulties", () => {
  assert.deepEqual(QUESTION_TYPES, ["multiple-choice", "true-false", "short-answer"]);
  assert.deepEqual(DIFFICULTIES, ["easy", "medium", "hard"]);
});

test("schemas require every field", () => {
  for (const type of QUESTION_TYPES) {
    assert.deepEqual(questionSchema(type).required, ["topic", "prompt", "options", "answer", "explanation"]);
  }
  assert.equal(questionSchema("multiple-choice").properties.options.minItems, 4);
  assert.deepEqual(questionSchema("true-false").properties.answer.enum, ["True", "False"]);
  assert.equal(questionSchema("short-answer").properties.options.maxItems, 0);
  assert.deepEqual(taskSchema().required, ["topic", "instructions", "checklist"]);
  assert.deepEqual(gradeSchema().required, ["feedback", "verdict"]);
});

const base = { topic: "TCP", prompt: "Which?", answer: "b", explanation: "Because." };
const choice = { ...base, options: ["a", "b", "c", "d"] };

test("questionError: multiple choice needs 4 distinct options holding the answer", () => {
  assert.equal(questionError("multiple-choice", choice), null);
  for (const options of [["a", "b", "c"], ["a", "b", "c", "d", "e"], ["a", "b", "c", " B "], ["a", "b", "c", "  "], ["a", "b", "c", 4], "abcd"]) {
    assert.ok(questionError("multiple-choice", { ...choice, options }), String(options));
  }
  assert.match(questionError("multiple-choice", { ...choice, answer: "e" }), /one of the options/);
  for (const field of ["topic", "prompt", "answer", "explanation"]) {
    assert.match(questionError("multiple-choice", { ...choice, [field]: " " }), new RegExp(field));
  }
  for (const value of [null, "text", []]) assert.match(questionError("multiple-choice", value), /object/);
  assert.match(questionError("essay", choice), /type/);
});

test("questionError: true/false and short answer", () => {
  const truth = { ...base, options: ["True", "False"], answer: "False" };
  assert.equal(questionError("true-false", truth), null);
  for (const options of [["True"], ["Yes", "No"], ["True", "true"], ["True", "False", "Maybe"]]) {
    assert.ok(questionError("true-false", { ...truth, options }), String(options));
  }
  assert.ok(questionError("true-false", { ...truth, answer: "Maybe" }));
  assert.equal(questionError("short-answer", { ...base, options: [] }), null);
  assert.ok(questionError("short-answer", choice));
});

test("cleanQuestion trims, and spells the answer as its option", () => {
  const messy = { topic: " TCP ", prompt: " Which? ", options: [" A ", "Bee", "c", "d"], answer: " bee ", explanation: " x ", extra: 1 };
  assert.deepEqual(cleanQuestion("multiple-choice", messy), {
    topic: "TCP",
    prompt: "Which?",
    options: ["A", "Bee", "c", "d"],
    answer: "Bee",
    explanation: "x",
  });
  const truth = cleanQuestion("true-false", { ...base, options: ["false", "TRUE"], answer: "true" });
  assert.deepEqual([truth.options, truth.answer], [["True", "False"], "True"]);
  assert.equal(cleanQuestion("short-answer", { ...base, options: [], answer: " Three way " }).answer, "Three way");
});

test("taskError and cleanTask", () => {
  const task = { topic: " OSI ", instructions: " Explain. ", checklist: [" a ", "b"] };
  assert.equal(taskError(task), null);
  assert.equal(taskError({ ...task, checklist: Array(6).fill("x") }), null);
  for (const checklist of [["a"], Array(7).fill("x"), ["a", " "], ["a", 2], "ab", undefined]) {
    assert.match(taskError({ ...task, checklist }), /checklist/);
  }
  assert.match(taskError({ ...task, instructions: "" }), /instructions/);
  assert.deepEqual(cleanTask(task), { topic: "OSI", instructions: "Explain.", checklist: ["a", "b"] });
});

test("gradeError", () => {
  assert.equal(gradeError({ verdict: "partial", feedback: "" }), null);
  assert.match(gradeError({ score: 1, feedback: "x" }), /verdict/); // the model no longer picks a number
  assert.match(gradeError({ verdict: "correct" }), /feedback/);
  assert.match(gradeError(null), /object/);
});

test("gradeChoice", () => {
  assert.equal(gradeChoice({ answer: "True" }, " true "), 1);
  assert.equal(gradeChoice({ answer: "True" }, "False"), 0);
  assert.equal(gradeChoice({ answer: "True" }, ""), 0);
  assert.equal(gradeChoice({ answer: "True" }, null), 0);
});

const question = (id, topic, more = {}) => ({ id, topic, quizId: "z", ...more });
const attempt = (questionId, score, createdAt = 1) => ({ questionId, score, createdAt });

test("topicStats: latest graded attempt per question, grouped, weakest first", () => {
  const questions = [question(1, "Routing"), question(2, " routing "), question(3, "DNS"), question(4, "Unanswered")];
  const attempts = [
    attempt(1, 1, 5),
    attempt(1, 0, 2), // older
    attempt(1, null, 9), // not graded
    attempt(2, 0),
    attempt(3, 0.5),
    attempt(4, null),
    attempt(99, 1), // question gone
  ];
  assert.deepEqual(topicStats(questions, attempts), [
    { topic: "DNS", average: 0.5, answered: 1, weak: true },
    { topic: "Routing", average: 0.5, answered: 2, weak: true },
  ]);
  assert.deepEqual(topicStats(questions, []), []);
});

test("topicStats: the weaker topic comes first, whatever its name", () => {
  const questions = [question(1, "Addressing"), question(2, "Zones")];
  const attempts = [attempt(1, 1), attempt(2, 0)];
  assert.deepEqual(
    topicStats(questions, attempts).map(({ topic, average }) => [topic, average]),
    [["Zones", 0], ["Addressing", 1]],
  );
});

test("topicStats: an average of exactly 0.7 is not weak", () => {
  const scores = [1, 1, 1, 0.5, 0];
  const questions = scores.map((_, i) => question(i, "T"));
  assert.equal(topicStats(questions, scores.map((score, i) => attempt(i, score)))[0].weak, false);
});

test("scoreHistory: one entry per run, newest first", () => {
  const questions = [question(1, "a"), question(2, "b"), question(3, "c", { quizId: "y" })];
  const attempts = [attempt(1, 1, 10), attempt(2, null, 10), attempt(3, null, 30), attempt(1, 0, 20), attempt(9, 1, 40)];
  assert.deepEqual(scoreHistory(questions, attempts), [
    { quizId: "y", createdAt: 30, average: null, graded: 0, total: 1 },
    { quizId: "z", createdAt: 20, average: 0, graded: 1, total: 1 },
    { quizId: "z", createdAt: 10, average: 1, graded: 1, total: 2 },
  ]);
  assert.deepEqual(scoreHistory([], []), []);
});

const sources = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}` }));
const seeded = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

test("pickSources: no repeat until every chunk is used", () => {
  assert.deepEqual(pickSources([], 5), []);
  const picked = pickSources(sources.slice(0, 4), 10, { random: seeded(3) }).map((chunk) => chunk.id);
  assert.equal(picked.length, 10);
  assert.equal(new Set(picked.slice(0, 4)).size, 4);
  assert.equal(new Set(picked.slice(4, 8)).size, 4);
  assert.equal(new Set(picked.slice(8)).size, 2);
});

test("pickSources: half, rounded up, come from weak topics", () => {
  const questions = [1, 2, 3, 4].map((i) => question(i, "weak", { chunkId: `c${i}` }));
  const attempts = questions.map((q) => attempt(q.id, 0));
  const weakIds = ["c1", "c2", "c3", "c4"];
  for (let seed = 1; seed <= 30; seed += 1) {
    const picked = pickSources(sources, 5, { questions, attempts, random: seeded(seed) }).map((chunk) => chunk.id);
    assert.equal(new Set(picked).size, 5);
    assert.ok(picked.slice(0, 3).every((id) => weakIds.includes(id)), picked.join());
  }
  const strong = questions.map((q) => attempt(q.id, 1));
  const spread = new Set();
  for (let seed = 1; seed <= 30; seed += 1) {
    spread.add(pickSources(sources, 1, { questions, attempts: strong, random: seeded(seed * 977) })[0].id);
  }
  assert.ok([...spread].some((id) => !weakIds.includes(id)));
});

test("pickSources: only half, rounded up, are reserved for weak topics", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}` }));
  const questions = many.slice(10).map((chunk) => question(chunk.id, "weak", { chunkId: chunk.id }));
  const attempts = questions.map((q) => attempt(q.id, 0));
  const unshuffled = () => 0.999999; // every swap leaves the order as it is
  const pick = (count) => pickSources(many, count, { questions, attempts, random: unshuffled }).map((c) => c.id);
  assert.deepEqual(pick(5), ["c10", "c11", "c12", "c0", "c1"]);
  assert.deepEqual(pick(4), ["c10", "c11", "c0", "c1"]);
  assert.deepEqual(pick(1), ["c10"]);
});

test("quizFormError", () => {
  const types = ["true-false"];
  for (const count of [1, 10, "5"]) assert.equal(quizFormError({ count, types }), null);
  for (const count of [0, 11, 2.5, "", "x"]) assert.match(quizFormError({ count, types }), /1 to 10/);
  assert.match(quizFormError({ count: 5, types: [] }), /at least one/);
});

test("ollamaUrlError: only this computer, and only the address", () => {
  for (const ok of ["http://localhost:11434", "https://127.0.0.1/", " http://[::1]:11434 "]) {
    assert.equal(ollamaUrlError(ok), null, ok);
  }
  const bad = [
    "",
    "localhost:11434",
    "ftp://localhost",
    "http://example.com",
    "http://192.168.1.5:11434",
    "http://localhost.example.com",
    "http://user:pass@localhost",
    "http://localhost@example.com",
    "http://localhost/api",
    "http://localhost?x=1",
    "http://localhost?",
    "http://localhost#a",
  ];
  for (const url of bad) assert.match(ollamaUrlError(url), /this computer/, url);
});
