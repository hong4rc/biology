#!/usr/bin/env node
// Self-contained validator for the quiz app — no dependencies.
// Checks every data/*.json question set for a valid schema and verifies
// that index.html wires each set in (dataUrl + storageKey).
// Sets with a "cases" map also get their case texts and pictures checked.
// Run:  node test/validate-quizzes.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data');

let failures = 0;
const fail = (msg) => { console.error('  ✗ ' + msg); failures++; };
const ok = (msg) => console.log('  ✓ ' + msg);

// Name-by-name lookup: GitHub Pages is case-sensitive, a Mac disk usually is not,
// so existsSync() would pass a picture that is missing on the live site.
const fileExists = (rel) => {
  let dir = root;
  for (const part of rel.split('/')) {
    try { if (!readdirSync(dir).includes(part)) return false; } catch { return false; }
    dir = join(dir, part);
  }
  return true;
};

const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
const files = readdirSync(dataDir).filter((f) => f.endsWith('.json'));

if (files.length === 0) fail('no question-set JSON files found in data/');

for (const file of files) {
  console.log(`\n${file}`);
  let doc;
  try {
    doc = JSON.parse(readFileSync(join(dataDir, file), 'utf8'));
  } catch (e) {
    fail(`invalid JSON: ${e.message}`);
    continue;
  }

  if (typeof doc.title !== 'string' || !doc.title.trim()) fail('missing/empty "title"');
  if (typeof doc.storageKey !== 'string' || !doc.storageKey.trim()) fail('missing/empty "storageKey"');
  if (!Array.isArray(doc.questions) || doc.questions.length === 0) {
    fail('"questions" must be a non-empty array');
    continue;
  }

  const seenIds = new Set();
  let badQ = 0;
  for (const q of doc.questions) {
    const tag = `Q${q && q.id}`;
    if (!q || typeof q !== 'object') { fail(`${tag}: not an object`); badQ++; continue; }
    if (!Number.isInteger(q.id)) { fail(`${tag}: "id" must be an integer`); badQ++; }
    if (seenIds.has(q.id)) { fail(`${tag}: duplicate id`); badQ++; }
    seenIds.add(q.id);
    if (typeof q.text !== 'string' || !q.text.trim()) { fail(`${tag}: missing/empty "text"`); badQ++; }
    if (!Array.isArray(q.options) || q.options.length < 2) { fail(`${tag}: needs >= 2 options`); badQ++; continue; }
    if (q.options.some((o) => typeof o !== 'string' || !o.trim())) { fail(`${tag}: has empty option`); badQ++; }
    const inRange = (n) => Number.isInteger(n) && n >= 0 && n < q.options.length;
    if (Array.isArray(q.answer)) {
      // multi-select: 2+ distinct, in-range integers
      if (q.answer.length < 2) { fail(`${tag}: array "answer" needs >= 2 entries (use an integer for single-answer)`); badQ++; }
      else if (!q.answer.every(inRange)) { fail(`${tag}: "answer" [${q.answer}] has non-integer/out-of-range entry (0..${q.options.length - 1})`); badQ++; }
      else if (new Set(q.answer).size !== q.answer.length) { fail(`${tag}: "answer" [${q.answer}] has duplicates`); badQ++; }
    } else if (!inRange(q.answer)) {
      fail(`${tag}: "answer" (${q.answer}) out of range 0..${q.options.length - 1}`); badQ++;
    }
  }

  // cases: a shared vignette + picture that several questions point to
  const cases = doc.cases ?? {};
  const blocks = new Map();   // case key -> number of separate runs of questions
  doc.questions.forEach((q, i) => {
    if (!q || q.case === undefined) return;
    if (!Object.hasOwn(cases, q.case)) { fail(`Q${q.id}: unknown case "${q.case}"`); badQ++; return; }
    if (doc.questions[i - 1]?.case !== q.case) blocks.set(q.case, (blocks.get(q.case) ?? 0) + 1);
  });
  for (const [key, c] of Object.entries(cases)) {
    const tag = `case "${key}"`;
    if (!blocks.has(key)) { fail(`${tag}: no question uses it`); badQ++; }
    else if (blocks.get(key) > 1) { fail(`${tag}: its questions are not next to each other`); badQ++; }
    for (const f of ['title', 'text', 'image', 'alt']) {
      if (typeof c?.[f] !== 'string' || !c[f].trim()) { fail(`${tag}: missing/empty "${f}"`); badQ++; }
    }
    if (typeof c?.image === 'string' && !fileExists(c.image)) { fail(`${tag}: picture not found: ${c.image}`); badQ++; }
  }

  if (badQ === 0) ok(`${doc.questions.length} questions, schema valid`);

  // wiring: derive dataParam from filename and confirm index.html references it
  const param = file.replace(/\.json$/, '');
  if (!indexHtml.includes(`data/${file}`)) fail(`index.html does not reference data/${file}`);
  else if (!indexHtml.includes(`quiz.html?data=${param}`)) fail(`index.html missing quiz.html?data=${param} link`);
  else if (!indexHtml.includes(doc.storageKey)) fail(`index.html missing storageKey "${doc.storageKey}"`);
  else ok('wired into index.html');
}

console.log('');
if (failures > 0) {
  console.error(`FAIL — ${failures} problem(s) found`);
  process.exit(1);
}
console.log('PASS — all question sets valid and wired in');
