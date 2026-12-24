// Protect PDF's password rule (site/app/js/engine/password-rule.js) against the Android app's
// core/PdfPassword.kt, with Node only, no browser:
// - every password of tests/fixtures/password-rule.json gets the answer the Kotlin rule gave it;
// - the limit of 127 bytes of UTF-8, with characters of one to four bytes;
// - the answer doesn't hang on this runtime's Unicode version;
// - nothing is written to the console, and the answer is all the rule does;
// - where the app's :core is compiled (not on GitHub's runners), running
//   tools/build-password-rule.mjs again gives the committed files, byte for byte.
//
//   node tests/password-rule.test.mjs
//   USUGAMI_CORE_CLASSES=<folder>    :core's compiled classes, else <the app>/core/build/classes/kotlin/main
//   USUGAMI_KOTLIN_STDLIB=<jar>      else the newest in Gradle's cache
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { assert, root, appRepo } from './harness.mjs';
import { passwordProblem } from '../site/app/js/engine/password-rule.js';
import { REFUSED, RIGHT_TO_LEFT, LEFT_TO_RIGHT, ORDER } from '../site/app/js/engine/password-tables.js';
import { passwordRuleFiles, findKotlinStdlib, TABLES_PATH, FIXTURE_PATH } from '../tools/build-password-rule.mjs';

// All that is written from here on is kept, to check no password is among it.
let written = '';
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written += String(chunk);
    return write(chunk, ...rest);
  };
}

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  await fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}

const fixtureText = await readFile(join(root, FIXTURE_PATH), 'utf8');
const fixture = JSON.parse(fixtureText);

/** A table's ranges as [first, last, value], read here on its own to check the rule's reading. */
function ranges(table) {
  let next = 0;
  return table.split(' ').map((item) => {
    const m = /^([0-9a-f]+)(?:\+([0-9a-f]+))?(?::([0-9a-f]+))?$/.exec(item);
    assert(m, `a table item is not as written: ${item}`);
    const first = next + parseInt(m[1], 16);
    const last = first + parseInt(m[2] ?? '0', 16);
    next = last + 1;
    return [first, last, parseInt(m[3] ?? '1', 16)];
  });
}

/** code point -> the table's value */
function codePoints(table) {
  const values = new Map();
  for (const [first, last, value] of ranges(table)) {
    for (let c = first; c <= last; c++) values.set(c, value);
  }
  return values;
}

const refused = codePoints(REFUSED);
const marks = codePoints(ORDER);

await test('every password of the fixture gets the answer the app gives it', () => {
  assert(/^[\n\x20-\x7e]*$/.test(fixtureText), 'the fixture is not plain ASCII');
  assert(fixture.length >= 6000, `${fixture.length} passwords`);
  const outcomes = new Map();
  const wrong = [];
  fixture.forEach(([password, expected], i) => {
    const before = written.length;
    const answer = passwordProblem(password);
    assert(written.length === before, `the rule wrote something (entry ${i})`);
    // Entry numbers, never the password.
    if (answer !== expected) wrong.push(`entry ${i}: ${answer}, the app says ${expected}`);
    outcomes.set(expected, (outcomes.get(expected) ?? 0) + 1);
  });
  assert(!wrong.length, `${wrong.length} differ:\n${wrong.slice(0, 20).join('\n')}`);
  assert(outcomes.size === 4, `outcomes ${[...outcomes.keys()]}`);
  for (const [outcome, n] of outcomes) assert(n >= 300, `only ${n} give ${outcome}`);
  // Sequences NFKC may compose, reorder or change.
  const sequences = fixture.filter(([p, outcome]) => outcome !== 'too_long' && /[\p{M}\u1100-\u11ff]/u.test(p));
  assert(sequences.length >= 500, `only ${sequences.length} sequences with marks or jamo`);
});

await test('the answer is the same however often and in whatever order it is asked', () => {
  for (let i = fixture.length - 1; i >= 0; i -= 3) {
    assert(passwordProblem(fixture[i][0]) === fixture[i][1], `entry ${i} changed its answer`);
  }
});

await test('127 bytes of UTF-8 pass and 128 are too long', () => {
  // [character, its bytes, the answer when short enough]
  const units = [
    ['a', 1, null], ['\u00e9', 2, null], ['\u0915', 3, null], ['\u{1f600}', 4, null], ['\u05d0', 2, null],
    // A lone surrogate is one byte to Kotlin, which writes "?".
    ['\ud800', 1, 'character'],
  ];
  for (const [unit, size, answer] of units) {
    for (const bytes of [126, 127, 128]) {
      // Filled up with "a" (or more of a right-to-left letter's own kind) to the byte.
      const password = unit.repeat(Math.floor(bytes / size)) + 'a'.repeat(bytes % size);
      const expected = bytes > 127 ? 'too_long' : answer ?? (unit === '\u05d0' && bytes % size ? 'direction' : null);
      assert(passwordProblem(password) === expected, `U+${unit.codePointAt(0).toString(16)} at ${bytes} bytes`);
    }
  }
  assert(passwordProblem('a'.repeat(1_000_000)) === 'too_long', 'a long paste');
  assert(passwordProblem('') === null, 'empty');
});

await test('the tables hold ascending ranges, and no code point is in two of the first three', () => {
  const seen = new Set();
  for (const table of [REFUSED, RIGHT_TO_LEFT, LEFT_TO_RIGHT]) {
    for (const c of codePoints(table).keys()) {
      assert(c <= 0x10ffff && !seen.has(c), `U+${c.toString(16)}`);
      seen.add(c);
    }
  }
});

// The rule asks normalize('NFKC') only about code points the tables don't refuse. This fails if a
// runtime's Unicode data had another answer for one of them.
await test(`NFKC leaves every accepted code point alone (Unicode ${process.versions.unicode} here)`, () => {
  for (let c = 0; c <= 0x10ffff; c++) {
    if (refused.has(c)) continue;
    const character = String.fromCodePoint(c);
    assert(character.normalize('NFKC') === character, `U+${c.toString(16)}`);
  }
});

await test('marks in the wrong order are refused without the browser knowing them', () => {
  const list = [...marks.keys()];
  const normalize = String.prototype.normalize;
  // This runtime orders the marks as the table does.
  for (const a of list) {
    for (const b of list) {
      const pair = String.fromCodePoint(a, b);
      assert((pair.normalize('NFD') !== pair) === (marks.get(a) > marks.get(b)), `U+${a.toString(16)} U+${b.toString(16)}`);
    }
  }
  // An old browser: it knows none of them, so normalising changes nothing.
  String.prototype.normalize = function () { return String(this); };
  try {
    for (const a of list) {
      for (const b of list) {
        if (marks.get(a) > marks.get(b)) assert(passwordProblem(`q${String.fromCodePoint(a, b)}`) === 'character', `U+${a.toString(16)} U+${b.toString(16)}`);
      }
    }
  } finally {
    String.prototype.normalize = normalize;
  }
});

const core = process.env.USUGAMI_CORE_CLASSES || join(appRepo, 'core', 'build', 'classes', 'kotlin', 'main');
const kotlin = process.env.USUGAMI_KOTLIN_STDLIB || findKotlinStdlib();
const source = join(core, '..', '..', '..', '..', 'src', 'main', 'java', 'io', 'github', 'nath_goa', 'usugami', 'core', 'PdfPassword.kt');
function javaIs21() {
  try {
    return /^javac 21\b/m.test(execFileSync('javac', ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JAVA_TOOL_OPTIONS: '', _JAVA_OPTIONS: '' } }));
  } catch {
    return false;
  }
}
const missing = !existsSync(join(core, 'io', 'github', 'nath_goa', 'usugami', 'core', 'PdfPassword.class'))
  ? `no compiled PdfPassword under ${core} (USUGAMI_CORE_CLASSES)`
  : !existsSync(source) ? `no PdfPassword.kt at ${source}`
    : !kotlin ? 'no kotlin-stdlib jar (USUGAMI_KOTLIN_STDLIB)'
      : !javaIs21() ? 'no JDK 21' : null;
if (missing) {
  console.log(`skip - making the table and the fixture again: ${missing}`);
} else {
  await test('the app\'s rule, asked again, gives the committed table and fixture', async () => {
    const files = await passwordRuleFiles({ core, kotlin, source });
    for (const path of [TABLES_PATH, FIXTURE_PATH]) {
      assert(files[path] === await readFile(join(root, path), 'utf8'), `${path} is not what the app's rule gives: run node tools/build-password-rule.mjs`);
    }
  });
}

await test('nothing written while testing holds a password of the fixture', () => {
  // Shorter ones turn up in any English line; the calls themselves wrote nothing (above).
  const leaked = fixture.findIndex(([password]) => password.length >= 6 && written.includes(password));
  assert(leaked < 0, `entry ${leaked} is in the output`);
});

console.log(`${count} tests passed (${((Date.now() - started) / 1000).toFixed(1)} s).`);
