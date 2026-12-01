// Writes the web app's watermark outlines (site/app/js/engine/mark-glyphs.js) from the Android
// app's core/MarkGlyphs.kt: the same numbers and the same outlines, character for character, as
// JavaScript. The app's tools/make_mark_glyphs.py makes its file from Segoe UI Semibold and the
// app's icon; run this after the app's outlines change.
//
//   node tools/import-mark-glyphs.mjs           writes site/app/js/engine/mark-glyphs.js
//   node tools/import-mark-glyphs.mjs --check   exit code 1 if it differs from the app's
//   options: --app <folder>  the app's repository (default: ../pdfer next to this one)
//            --out <file>    write (or check) that file instead
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = join(repoRoot, 'site', 'app', 'js', 'engine', 'mark-glyphs.js');
const DEFAULT_APP = resolve(repoRoot, '..', 'pdfer');
/** Where MarkGlyphs.kt is in the app's repository. */
export const KT_PATH = join('core', 'src', 'main', 'java', 'io', 'github', 'nath_goa', 'usugami', 'core', 'MarkGlyphs.kt');

const CONSTANTS = ['UNITS_PER_EM', 'ADVANCE', 'CAP_HEIGHT', 'X_MIN', 'Y_MIN', 'X_MAX', 'Y_MAX'];

/** `text` as // comment lines of at most 100 characters. */
function comment(text) {
  const lines = [];
  let line = '//';
  for (const word of text.split(' ')) {
    if (line.length > 2 && line.length + 1 + word.length > 100) {
      lines.push(line);
      line = '//';
    }
    line += ` ${word}`;
  }
  lines.push(line);
  return lines;
}

/**
 * mark-glyphs.js as it is made from `kt`, MarkGlyphs.kt's text. Throws an Error naming what it
 * can't find, when the app's file isn't laid out as expected.
 * @param {string} kt
 * @returns {string}
 */
export function markGlyphsJs(kt) {
  const text = kt.replace(/\r\n/g, '\n');
  const made = text.match(/^\/\/ Made by (.+?)\.?$/m);
  if (!made) throw new Error('MarkGlyphs.kt: no "// Made by" line');
  const values = {};
  for (const name of CONSTANTS) {
    const m = text.match(new RegExp(`const val ${name} = (-?[0-9]+(?:\\.[0-9]+)?)f?\\b`));
    if (!m) throw new Error(`MarkGlyphs.kt: no ${name}`);
    values[name] = String(Number(m[1]));
  }
  // Each layer: a // comment line, then MarkLayer(0xRRGGBB, alpha, "..." + "..." ...),
  const layers = [];
  const re = /\/\/ ([^\n]+)\n\s*MarkLayer\((0x[0-9A-Fa-f]{6}), ([0-9.]+)f,\s*((?:"[^"\\]*"\s*\+?\s*)+),?\s*\),/g;
  for (const m of text.matchAll(re)) {
    const parts = [...m[4].matchAll(/"([^"]*)"/g)].map((p) => p[1]);
    for (const p of parts) {
      if (!/^(?:[MLQZ]|-?[0-9]+(?:\.[0-9]+)?| )*$/.test(p)) throw new Error(`MarkGlyphs.kt: an outline with more than M, L, Q, Z and numbers in ${m[1]}`);
    }
    layers.push({ comment: m[1], rgb: m[2].toUpperCase().replace(/^0X/, '0x'), alpha: String(Number(m[3])), parts });
  }
  const all = (text.match(/MarkLayer\(/g) || []).length;
  if (!layers.length || layers.length !== all) throw new Error(`MarkGlyphs.kt: ${layers.length} of its ${all} layers read`);

  const out = [
    ...comment('Made by tools/import-mark-glyphs.mjs from the Android app\'s core/MarkGlyphs.kt: the same numbers and outlines, as JavaScript. Don\'t change it by hand: run the script again (with --check, it tells whether this file is still the app\'s; tests/mark.test.mjs compares them too, when the app\'s repository is next to this one).'),
    ...comment(`The app's file was made by its ${made[1]}.`),
    '//',
    '// The word "Usugami" in Segoe UI Semibold as the banners set it, then the app\'s logo, a circle 1.5',
    '// times the capitals\' height centred on them. The word\'s baseline starts at the origin, y up, in',
    '// font units (UNITS_PER_EM to the font size).',
    '',
    `export const UNITS_PER_EM = ${values.UNITS_PER_EM};`,
    '',
    '/** The mark\'s width: the word (8042, its letters\' advance widths), a gap, and the logo\'s circle. */',
    `export const ADVANCE = ${values.ADVANCE};`,
    '',
    '/** The capitals\' height, which the logo\'s circle is centred on. */',
    `export const CAP_HEIGHT = ${values.CAP_HEIGHT};`,
    '',
    '/** The outlines\' bounds. */',
    ...['X_MIN', 'Y_MIN', 'X_MAX', 'Y_MAX'].map((c) => `export const ${c} = ${values[c]};`),
    '',
    '/**',
    ' * The shapes, painted in this order, each filled in its colour (0xRRGGBB) at its opacity by the',
    ' * nonzero winding rule: "M x y" starts a contour, "L x y" draws a line to (x, y), "Q x1 y1 x y" a',
    ' * quadratic curve through the control point (x1, y1), and "Z" closes it.',
    ' */',
    'export const LAYERS = Object.freeze([',
  ];
  for (const l of layers) {
    out.push(`  // ${l.comment}`, '  Object.freeze({', `    rgb: ${l.rgb},`, `    alpha: ${l.alpha},`, '    outline:');
    l.parts.forEach((p, i) => out.push(`      '${p}'${i === l.parts.length - 1 ? ',' : ' +'}`));
    out.push('  }),');
  }
  out.push(']);', '');
  return out.join('\n');
}

async function main(args) {
  let appDir = DEFAULT_APP;
  let outFile = DEFAULT_OUT;
  let check = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--check') check = true;
    else if (a === '--app' && args[i + 1]) appDir = resolve(args[++i]);
    else if (a === '--out' && args[i + 1]) outFile = resolve(args[++i]);
    else {
      console.error(`Unknown argument: ${a}\nUsage: node tools/import-mark-glyphs.mjs [--check] [--app <folder>] [--out <file>]`);
      return 2;
    }
  }
  const kt = join(appDir, KT_PATH);
  if (!existsSync(kt)) {
    console.error(`The app's MarkGlyphs.kt isn't at ${kt} (give the app's repository with --app).`);
    return 2;
  }
  const js = markGlyphsJs(await readFile(kt, 'utf8'));
  if (check) {
    const now = existsSync(outFile) ? await readFile(outFile, 'utf8') : null;
    if (now === js) {
      console.log(`${outFile} is the app's MarkGlyphs.kt.`);
      return 0;
    }
    console.error(`${outFile} differs from the app's MarkGlyphs.kt: run node tools/import-mark-glyphs.mjs`);
    return 1;
  }
  await writeFile(outFile, js);
  console.log(`Wrote ${outFile}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
