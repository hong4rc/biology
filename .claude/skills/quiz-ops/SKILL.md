---
name: quiz-ops
description: Orchestrates all quiz app work: importing new question sets from .doc/.docx and PDF (incl. scanned / image-only) files, modifying the quiz engine (quiz.html), and validating quiz data. Triggers on: add quiz, import quiz, new question set, thêm bộ câu hỏi, parse docx, parse pdf, pdf, scanned pdf, image pdf, add subject, split into sets, chia đề, tách bộ, N đề, fix quiz, update quiz engine, improve UX, modify quiz.html, quiz bug, validate, check quizzes, kiểm tra, run again, re-run, update again. NOT for: general web development outside this project, or non-quiz static site work.
---

# quiz-ops · Quiz App Orchestrator

Routes and coordinates all work across the three quiz specialists. Every quiz task flows through this skill.

## Agents

| Agent | Role | Model |
|---|---|---|
| `quiz-importer` | Parse .docx → `data/<name>.json` + wire `index.html` | sonnet |
| `quiz-validator` | Run `node test/validate-quizzes.mjs` | haiku |
| `quiz-engine` | Modify `quiz.html` state model / UX | sonnet |

## Phase 0: Context Check

Before routing, check for in-progress work:
- `_workspace/<name>_draft.json` exists → likely mid-import; ask the user if they want to resume or start fresh.
- `_workspace/` absent or empty → fresh run.

## Phase 1: Route

Classify the request and pick the right flow:

| Request | Flow | Gate? |
|---|---|---|
| Add / import a quiz set (.doc/.docx) | Import flow (Phase 2) | Yes |
| Import from a PDF / scanned PDF, or split a set into N | Import flow — PDF path (Phase 2) | Numeric spot-check only |
| Fix / update quiz.html / UX | Engine flow (Phase 3) | No |
| Validate / check data | Validate flow (Phase 4) | No |

## Phase 2: Import Flow

Source .docx files typically carry no answer key — correct answers must be filled from domain knowledge. A mandatory gate prevents committing uncertain answers.

```
[quiz-importer — Phase A: Draft]
  Parse .docx, write _workspace/<name>_draft.json
  Flag uncertain answers with _todo: true
  Print summary + list of TODO questions

↓ GATE: User reviews and corrects uncertain answers ↓

[quiz-importer — Phase B: Finalize]
  Apply corrections, strip _todo fields
  Write data/<name>.json
  Append TESTS[] entry to index.html

[quiz-validator]
  Run node test/validate-quizzes.mjs
  Report PASS or FAIL with fix guidance
```

**Presenting the gate:** Show each TODO question with its text and options. Ask the user to confirm or correct by replying with something like "Q3→B, Q7→C" (letter) or "Q3→1, Q7→2" (0-based index). Convert letters to 0-based before passing to Phase B.

### PDF sources (text or scanned / image-only)

Full playbook + concrete commands: `references/pdf-import.md`. The flow:

1. **Detect** — `pdftotext "f.pdf" - | wc -c`. Near-zero = no text layer =
   **scanned** → render+read path. Real char count = **text PDF** → `pdftotext`,
   hand to the docx parse flow above.
2. **Render (scanned)** — `pdftoppm -png -r 110 "f.pdf" <dir>/p` → `p-001.png…`;
   Read the PNGs with the Read tool — that IS the OCR step.
3. **Map + page-offset gotcha** — TOC = *printed* numbers; PDF page ≠ printed
   (front matter = constant offset, each Part divider = +1 more). Verify footers,
   fix DISJOINT PDF page ranges per chapter (disjoint → no dupes).
4. **Fan out (parallel)** — one `quiz-importer` per chapter with its range +
   shared BRIEF + target count + output path; each over-produces `quota+3`.
5. **Merge → dedup → trim** — Node script: validate (4 distinct options, answer
   0–3), dedup by normalized text, trim to quota, report usable-vs-quota.
6. **Split into N (optional)** — round-robin each chapter across N sets (question
   `i` → set `i mod N`); if every quota is a multiple of N each set is a
   **balanced mock exam** (identical chapter mix), NOT one-per-set.
7. **Wire + validate** — ONE `TESTS[]` group entry with a `sets: [...]` array
   (never N top-level cards; `icon` = valid **Material Icons Round** name;
   per set `?data=`/filename/`storageKey` agree), then
   `node test/validate-quizzes.mjs` must PASS.

**Gate for PDF:** answers are grounded in the source by construction, so the docx-style review gate is largely N/A — only flag uncertain **numeric** facts (angles, %, counts) for user spot-review.

## Phase 3: Engine Flow

```
[quiz-engine]
  Implement the requested change in quiz.html
  Preserve state model invariants

[quiz-validator] — only if data loading was touched
  Run node test/validate-quizzes.mjs
```

## Phase 4: Validate Flow

```
[quiz-validator]
  Run node test/validate-quizzes.mjs
  Report results
```

## Execution Mode

**Subagent** — most phases are sequential and data-dependent: each agent is spawned with the `Agent` tool after the previous step completes (or after the gate).

**Exception — PDF fan-out is parallel.** In the PDF import path (Phase 2), question generation is both parallelizable and context-heavy, so spawn one `quiz-importer` per chapter concurrently, each on a DISJOINT page range. The merge/dedup/trim, split, and wire+validate steps that follow are sequential again.

## Data Passing

- Draft files: `_workspace/<name>_draft.json` (intermediate, not committed)
- PDF renders + per-chapter output: `_workspace/p-*.png`, `_workspace/<chapter>.json` (intermediate)
- Final quiz files: `data/<name>.json` (one per set when split into N)
- Validator results: relayed directly from the agent's return

## Error Handling

| Error | Action |
|---|---|
| quiz-importer cannot parse .docx | Stop; report error; ask user to verify file path |
| PDF page ranges overlap across subagents | Duplicate questions — merge dedup catches most; re-fix DISJOINT ranges |
| Invalid `icon` name in a new TESTS[] entry | Renders as raw text — use a real Material Icons Round name |
| quiz-validator FAIL after import | Relay failures with fix suggestions; do NOT mark import complete |
| quiz-engine change breaks validation | Relay failures; recommend reverting the change |
| Question count < 10 after parse | Warn before proceeding; likely a parse failure |

## Test Scenarios

**Normal — add new quiz set:**
1. User provides path to a `.docx` file
2. quiz-importer Phase A: parses, produces draft with 5 TODOs
3. Gate: user reviews, corrects answers ("Q3→B, Q12→A, Q45→C, Q67→B, Q89→D")
4. quiz-importer Phase B: finalizes `data/new-subject.json`, wires `index.html`
5. quiz-validator: PASS — reports new set name and count

**Error — unparseable docx:**
1. quiz-importer cannot extract XML
2. Reports the error with the raw exception
3. Asks user to confirm file path or provide a different file

**Normal — fix quiz engine:**
1. User asks to change auto-advance delay from 0.85s to 1.2s
2. quiz-engine reads quiz.html, finds the timer constant, updates it
3. quiz-validator: skipped (data loading not touched)
4. Reports the changed line

**Normal — validate only:**
1. quiz-validator runs `node test/validate-quizzes.mjs`
2. Reports PASS with all set names and question counts
