// Writes the web app's password rule's data from the Android app's own rule, core/PdfPassword.kt:
// the tables site/app/js/engine/password-tables.js and the test's fixture
// tests/fixtures/password-rule.json. tools/password-rule/PasswordRule.java asks the compiled Kotlin
// class about every code point and about each password of the fixture, so nothing about Unicode is
// typed here or taken from Node or a browser. Run it after the app's rule changes (compile the
// app's :core first). Needs JDK 21.
//
//   node tools/build-password-rule.mjs
//   options: --core <folder>    :core's compiled Kotlin classes
//                               (default: ../pdfer/core/build/classes/kotlin/main)
//            --kotlin <jar>     kotlin-stdlib (default: the newest in Gradle's cache)
//            --source <file>    PdfPassword.kt the classes were compiled from
//                               (default: its place in the repository --core is in)
//            --out <folder>     write there, under the same paths, instead of into this repository
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TABLES_PATH = 'site/app/js/engine/password-tables.js';
export const FIXTURE_PATH = 'tests/fixtures/password-rule.json';
const CLASS = join('io', 'github', 'nath_goa', 'usugami', 'core', 'PdfPassword.class');
const KT = join('src', 'main', 'java', 'io', 'github', 'nath_goa', 'usugami', 'core', 'PdfPassword.kt');

/** The newest kotlin-stdlib jar in Gradle's cache, or null. */
export function findKotlinStdlib() {
  const cache = join(homedir(), '.gradle', 'caches', 'modules-2', 'files-2.1', 'org.jetbrains.kotlin', 'kotlin-stdlib');
  if (!existsSync(cache)) return null;
  const versions = readdirSync(cache).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const version of versions) {
    for (const hash of readdirSync(join(cache, version))) {
      const jar = join(cache, version, hash, `kotlin-stdlib-${version}.jar`);
      if (existsSync(jar)) return jar;
    }
  }
  return null;
}

/** Ranges [first, last, value] as hexadecimal steps: see password-rule.js, which reads them. */
function encode(ranges, withValue) {
  let next = 0;
  return ranges.map(([first, last, value]) => {
    let item = (first - next).toString(16);
    if (last > first) item += `+${(last - first).toString(16)}`;
    if (withValue) item += `:${value.toString(16)}`;
    next = last + 1;
    return item;
  }).join(' ');
}

/** `text` as the lines of a string constant no longer than about 110 characters. */
function constant(name, text) {
  const lines = [];
  let line = '';
  for (const item of text.split(' ')) {
    if (line && line.length + item.length > 100) {
      lines.push(`${line} `);
      line = '';
    }
    line += line ? ` ${item}` : item;
  }
  lines.push(line);
  return `export const ${name} =\n${lines.map((l) => `  '${l}'`).join(' +\n')};\n`;
}

/** A JSON string in plain ASCII. */
function ascii(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * The two files' texts, as {TABLES_PATH: text, FIXTURE_PATH: text}.
 * @param {{ core: string, kotlin: string, source: string }} options
 */
export async function passwordRuleFiles({ core, kotlin, source }) {
  const compiled = join(core, CLASS);
  if (!existsSync(compiled)) throw new Error(`No ${CLASS} under ${core}: compile the app's :core (--core).`);
  if (statSync(source).mtimeMs > statSync(compiled).mtimeMs) throw new Error(`${compiled} is older than ${source}: compile :core again.`);
  const sourceHash = createHash('sha256').update((await readFile(source, 'utf8')).replace(/\r\n/g, '\n')).digest('hex');

  const tmp = await mkdtemp(join(tmpdir(), 'usugami-password-'));
  try {
    // Options meant for builds here (proxies) would only add noise.
    const env = { ...process.env };
    delete env.JAVA_TOOL_OPTIONS;
    delete env._JAVA_OPTIONS;
    const classPath = [core, kotlin].join(delimiter);
    execFileSync('javac', ['-encoding', 'UTF-8', '-d', tmp, '-cp', classPath, join(repoRoot, 'tools', 'password-rule', 'PasswordRule.java')], { env, stdio: 'inherit' });
    const answers = join(tmp, 'answers.json');
    execFileSync('java', ['-cp', [tmp, classPath].join(delimiter), 'PasswordRule', answers], { env, stdio: 'inherit' });
    const data = JSON.parse(await readFile(answers, 'utf8'));

    for (const outcome of [null, 'too_long', 'character', 'direction']) {
      const count = data.passwords.filter((p) => p[1] === outcome).length;
      if (count < 300) throw new Error(`Only ${count} passwords in the fixture give ${outcome}.`);
    }
    if (data.passwords.length < 6000) throw new Error(`Only ${data.passwords.length} passwords in the fixture.`);

    const tables = [
      '// Made by tools/build-password-rule.mjs, which asked the Android app\'s own password rule',
      '// (core/PdfPassword.kt, compiled) about every code point from 0 to 10FFFF. Don\'t change it by hand:',
      '// run the script again after the app\'s rule changes.',
      '// PdfPassword.kt (SHA-256, LF line ends):',
      `// ${sourceHash}`,
      `// Java ${data.java}, Unicode ${data.unicode}.`,
      '// Unicode Character Database (https://www.unicode.org/ucd/), Copyright © 1991-2026 Unicode, Inc., Unicode-3.0.',
      '//',
      '// Each table is ranges of code points, ascending: "step+more" in hexadecimal, where step counts from',
      '// the end of the range before to this one\'s first code point, and more (left out when 0) is how',
      '// many follow it. ORDER\'s ranges end in ":place".',
      '',
      '/** Refused whatever stands around them. */',
      constant('REFUSED', encode(data.refused)),
      '/** Accepted, written right to left. */',
      constant('RIGHT_TO_LEFT', encode(data.rightToLeft)),
      '/** Accepted, written left to right. */',
      constant('LEFT_TO_RIGHT', encode(data.leftToRight)),
      '/** The accepted combining marks and their place in canonical order: a lower one goes first. */',
      constant('ORDER', encode(data.order, true)),
    ].join('\n');
    const fixture = `[\n${data.passwords.map((p) => ascii(p)).join(',\n')}\n]\n`;
    return { [TABLES_PATH]: tables, [FIXTURE_PATH]: fixture };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function main(args) {
  const options = { core: resolve(repoRoot, '..', 'pdfer', 'core', 'build', 'classes', 'kotlin', 'main'), kotlin: null, source: null, out: repoRoot };
  for (let i = 0; i < args.length; i++) {
    const name = args[i].slice(2);
    if (!args[i].startsWith('--') || !(name in options) || !args[i + 1]) {
      console.error(`Unknown argument: ${args[i]}\nUsage: node tools/build-password-rule.mjs [--core <folder>] [--kotlin <jar>] [--source <file>] [--out <folder>]`);
      return 2;
    }
    options[name] = resolve(args[++i]);
  }
  options.kotlin ??= findKotlinStdlib();
  if (!options.kotlin) {
    console.error('No kotlin-stdlib jar in Gradle\'s cache: give one with --kotlin.');
    return 2;
  }
  // <module>/build/classes/kotlin/main -> <module>
  options.source ??= resolve(options.core, '..', '..', '..', '..', KT);
  const files = await passwordRuleFiles(options);
  for (const [path, text] of Object.entries(files)) {
    const file = join(options.out, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    console.log(`Wrote ${file} (${Buffer.byteLength(text)} bytes).`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
