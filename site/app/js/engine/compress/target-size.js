// Decimal MB down to a whole kB, just like SizeTarget.kt. Parse as an integer so a typed
// limit can never round up. parseCount accepts local digits and checks for overflow.
import { parseCount } from '../page-selection.js';

/** A positive number of kB, or null for a missing or invalid limit. */
export function targetFromMB(text) {
  const value = text.trim();
  if (value.length > 32) return null;
  const match = /^(\p{Nd}*)(?:[.,٫](\p{Nd}*))?$/u.exec(value);
  if (!match) return null;
  const fraction = match[2] ?? '';
  // A fourth digit can only be a zero. Supplementary digits are not UTF-16 digits in Kotlin.
  if (/[\uD800-\uDFFF]/.test(value) || [...fraction.slice(3)].some((c) => parseCount(c) !== 0)) return null;
  const kb = parseCount(match[1] + fraction.slice(0, 3).padEnd(3, '0'));
  return kb > 0 ? kb : null;
}
