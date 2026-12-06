# PDF import + split-into-N (orchestrator playbook)

How quiz-ops coordinates a PDF question-set import. Two source kinds:
**text PDF** (has a text layer → `pdftotext` like a docx) and **scanned /
image-only PDF** (no text layer → render pages to PNG, read them as images to
generate NEW grounded questions). Validated on two scanned Vietnamese textbooks:
a 147-page biomechanics book → 300 questions → 5 balanced 60-question sets, and a
172-page functional-anatomy book → one 300-question set in book order.

The per-question generation contract (schema, quality rules) lives in the
`quiz-importer` agent under "Scanned / image-only PDF source" — this file is the
orchestration layer (detect → map → fan out → merge → split → wire).

## A. Detect source type

```bash
pdftotext "f.pdf" - | wc -c
```

- Near-zero char count (only whitespace / form-feeds) = **no text layer =
  scanned** → render+read path (B–G below).
- A real char count = **text PDF** → `pdftotext "f.pdf" out.txt` and parse like a
  docx (hand off to the normal docx flow with the extracted text).

## B. Render (scanned path)

```bash
pdftoppm -png -r 110 "f.pdf" <dir>/p     # → p-001.png, p-002.png, … (zero-padded)
```

110 dpi balances legibility vs image-token cost. Bump to ~200 for a single
blurry figure page, then re-render just that page. **Read the PNGs with the Read
tool — Read renders images visually; that IS the OCR step** (the model reads the
page). There is no separate OCR binary.

**If the Read tool rejects a page** ("unsupported or corrupt" / media removed),
re-render as **JPEG** — some PDFs' PNG output trips the image reader even at normal
size, while JPEG is accepted. This is per-book, not per-page (seen on the anatomy
book: every PNG rejected, every JPEG fine):

```bash
pdftoppm -jpeg -r 110 "f.pdf" <dir>/p    # → p-001.jpg, p-002.jpg, …
```

(macOS `sips -s format jpeg in.png --out out.jpg` also re-encodes a single file.)

## C. Map structure + the PAGE-OFFSET GOTCHA (critical)

Read the **Mục lục** (TOC) for chapter start pages — those are the **printed**
page numbers. PDF page ≠ printed page:

- Front matter (cover / TOC / title) adds a **constant** offset.
- Each "PHẦN / Part" divider page adds **+1 more** from that point on.

Verify a boundary by reading the candidate PNG and reading the printed number in
its footer. Real example: front matter = +4 (printed 1 = PDF 5); a Part II
divider added another +1, so Ch5–7 sat at printed+5.

**The offset can DRIFT within one book.** Figure-heavy scans insert *unnumbered*
full-page figures, so the offset grows mid-book (real example on the anatomy book:
stable +4 through Bài 7, then +6 by the nervous-system part). Don't assume one
constant — verify boundaries at several depths, and the TOC's printed start-pages
often run ~1 page early. When the offset is stable, disjoint ranges are simplest;
when it drifts, use the **overlapping-range + strict-ownership** approach in D.

Note: the `_page` field each question carries is the **PDF/filename number**
(tied to the rendered PNG, for traceability), not the book's printed footer.

## D. Fan out generation (parallel + context-heavy → subagents)

This is the one place the harness runs subagents in **parallel**: spawn one
`quiz-importer` per chapter / page sub-range, each with a **DISJOINT** range.
Give each subagent:

- the shared **BRIEF** (per-question schema + quality rules — see the agent file),
- its exact page-file list (e.g. `p-056.png … p-067.png`),
- a target question count, and
- an output file path (e.g. `_workspace/ch5.json`).

Weight the per-chapter counts toward the chapters the user asked to focus on.
Each subagent **over-produces `quota + 3`** so the merge can trim cleanly.

**Two ways to partition — pick per book:**

- *Disjoint ranges* — clean when the offset is stable and boundaries are exact.
- *Overlapping ranges + strict ownership* (**robust to drift** — preferred for
  figure-heavy scans): give each subagent a range that overlaps its neighbours by
  ~2 pages, and instruct it to *"generate ONLY from pages whose header/topic is YOUR
  chapter (BÀI N); SKIP any page belonging to an adjacent chapter or a Part
  divider."* Overlap guarantees no gaps; the skip rule guarantees no duplicates even
  when the true boundary drifted. Ask each subagent to report which pages it used.

**The source may already contain review MCQs** (e.g. "CÂU HỎI LƯỢNG GIÁ") — usually
with **no answer key**. Subagents may adapt them, but MUST derive each correct
answer from the lesson prose, never from the bare question; skip any they can't
ground. (They should also write fresh questions from the prose.)

## E. Merge → dedup → trim (deterministic Node script)

A throwaway Node script (not committed):

1. Load each chapter's JSON array.
2. Validate each question: exactly **4 distinct** options, `answer` in 0–3,
   non-empty `text`.
3. **Dedup** by normalized text (lowercase, strip diacritics/punctuation/space).
   Dedup **globally** across all chapters when ranges overlap (D) — neighbours can
   restate a shared concept.
4. **Trim** to the exact per-chapter quota (over-production makes this clean).
5. **Report per-chapter usable-vs-quota** before building anything.

## F. Optional — split into N balanced study sets

Round-robin distribute **each chapter's** questions across the N sets: question
`i` of a chapter → set `i mod N`. If every chapter quota is a multiple of N,
each set ends up with an **identical chapter composition** — a balanced mock
exam. This is what "chia đề / tách bộ / N đề" means here — **NOT**
one-chapter-per-set.

Then per set `k`: assign `id` 1..M, write `data/<name>-k.json` with its own
`title` and `storageKey`.

## G. Wire + validate

Append **one `TESTS[]` group entry** for the subject to `index.html`, with the
sets inside it — `sets: [{ title: 'Đề 1', url, dataUrl, storageKey }, …]`. The
landing page renders it as one expandable card; N top-level cards for one subject
clutter the list (the user asked for this on 2026-12-06).

- `icon` MUST be a valid **Material Icons Round** name — the page loads that font
  (`family=Material+Icons+Round`), NOT Material Symbols. An invalid name renders
  as raw text.
- The group gets one `accent` / `accentLight`; distinct subjects get distinct ones.
- The `<name>` in `?data=`, the JSON filename, and `storageKey` must all agree
  (the three-part contract from CLAUDE.md).

Then `node test/validate-quizzes.mjs` must **PASS**.

## Answer-review gate — mostly N/A when generating

quiz-ops's answer-review GATE exists for docx imports that ship no answer key.
When **generating** questions from source text the answer is grounded by
construction, so the gate is largely N/A. Still flag genuinely uncertain
**numeric** facts (angles, %, counts) for user spot-review before finalizing.
