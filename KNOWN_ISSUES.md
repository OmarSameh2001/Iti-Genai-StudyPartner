# Known issues

Found while building and reviewing Day 2, and left for later because normal use works without them. The most noticeable come first. "Seen" means it happened in a run; "by reading" means it was found in the code only.

When you fix one, add a test that fails without the fix, then delete the entry.

## Worth fixing first

### 1. A few quiz questions mark the right answer wrong
- **What happens:** 3 of 20 questions made from the demo files with the real model had a wrong or unclear answer. Seen:
  1. "Which of the following is NOT one of the four steps in the DHCP process?" All four options were real steps.
  2. "Indices make many searches faster…" was marked False, because "Indexes" was swapped for "Indices", which means the same.
  3. Two options, "DNS AAAA" and "AAAA", were both right.
- **Where:** `factProblem` in [js/quiz.js](js/quiz.js) for 1 and 3, `swapPhrase` in [js/logic.js](js/logic.js) for 2.
- **Fix:**
  1. Refuse questions containing "not" or "except" in this form.
  2. Refuse a replacement that starts with the same three or four letters as the original word.
  3. Refuse options where one contains the other as whole words.

### 2. Difficulty hardly changes a quiz
- **What happens:** easy, medium and hard give the same kind of questions when the subject has material. By reading.
- **Where:** `factPrompt` and `ownPrompt` in [js/quiz.js](js/quiz.js). Only the fallback `questionPrompt` mentions difficulty.
- **Fix:** add one short line per level to both prompts. Try it on the real model first, because longer prompts made its questions worse.

### 3. Arabic PDFs can be stored backwards
- **What happens:** an Arabic PDF printed by Chrome shows as Ready, but its letters are saved in reverse, so Ask cannot use it and nothing warns you. Seen. Arabic TXT and MD files are not affected. Arabic PDFs from other programs are untested.
- **Where:** `extractPdf` in [js/ingest.js](js/ingest.js), the line that joins `items`.
- **Cause:** PDF.js returns almost one item per letter, from left to right, and only reorders inside an item.
- **Fix:** group items into lines. Where neighbouring `rtl` items run left to right, read them right to left, but keep numbers and English words in their own order. Turn only U+FB50 to U+FDFF and U+FE70 to U+FEFF into ordinary letters with NFKC. Test with a PDF printed by Chrome: `arabic.pdf` in the fixtures does not show the problem. Files must be indexed again afterwards.

### 4. Task wording is fragile
- **What happens:** the small model copies format rules into the task. With "no lists, no headings" in the prompt, 6 of 6 tasks were only those words, so that wording was removed.
- **Where:** `SHAPE` in [js/tasks.js](js/tasks.js), checked by `taskStyleError` and `repairTask` in [js/logic.js](js/logic.js).
- **Remember:** after changing any prompt, try it on the real model. The automated tests use a fake one and cannot see this.
- **Smaller:** a long topic is cut at a word and can end awkwardly.
- **Facts are not checked:** a checklist can be wrong. Seen: a "third party" in the TCP handshake, which has two.

## Quizzes

- **False statements can still be true.** The app swaps one word to make a statement false, but cannot tell whether the new word really changes the meaning. The fix in number 1 catches spelling variants, not synonyms (`swapPhrase` in [js/logic.js](js/logic.js)).
- **The answer check compares words only.** A wrong answer built from the source's own words passes, and a correct answer in other words is refused (`isGrounded` in [js/logic.js](js/logic.js)).
- **Passages without a usable sentence** use the older prompt, whose explanation is written by the model and not checked.

## Ask

- **Answers can read badly.** The small model sometimes copies half a sentence from the source. Seen.
- **The number warning can be wrong.** "no one" can count as the number 1, stopping an answer halfway through a number can raise it, "80,443" without a space reads as one number, and Arabic number words and code such as `a[1]` are not checked (`unsupportedNumbers` in [js/logic.js](js/logic.js)).
- **Some covered questions may be refused.** In early tests on long, repetitive text the model refused 3 to 5 of 16. It answered 13 of 13 from the demo file, so check this with your own long files.
- **A follow-up can get past the similarity cutoff.** The second search adds the previous question, so an unrelated follow-up reaches the model, which then has to refuse by itself (`askQuestion` in [js/ask.js](js/ask.js)).
- **The similarity cutoff was chosen for `nomic-embed-text`.** It is untested with `bge-m3`, which PLAN.md suggests for Arabic (`MIN_SIMILARITY` in [js/ask.js](js/ask.js)).

## Indexing

- **Some Chinese, Japanese and Korean PDFs** need `vendor/pdfjs/cmaps/`, which is not in git. The README says how to restore it.

## Tests

- **"closing the indexing tab frees the file in the other one"** failed once with the processor at 100%, then passed three times alone. Look into it if it fails on a quiet computer.
