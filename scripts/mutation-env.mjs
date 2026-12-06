/**
 * **"The suite did not run" is not "a test turned red"** — the mutation
 * runner (`mutation-check.mjs`) has to tell the two apart.
 *
 * → After a mutation the suite can also fail to *load* (for example when the
 *   architecture of a native module does not match): vitest exits non-zero
 *   then as well — but that is not a failed guard, it is an environment
 *   problem. Reporting both as "a sham" leads to the exactly opposite
 *   conclusion ("these regression tests are props"), and a guard that really
 *   failed can be read as an environment problem just as easily. Both
 *   directions deceive.
 * → **An assertion that quotes the product says nothing about the run**
 *   (found on 2026-12-06): the break of M55 turned its test red as it
 *   should; the assertion printed the whole CSP script, a comment and a log
 *   sentence of that script say "failed to load" — and the runner read the
 *   quoted source as "the suite did not run" and refused to judge the guard.
 *   The message of an assertion and the lines of the diff it prints are
 *   left out before the sentences are looked for.
 */

/** The sentences of a run that did not happen */
export const ENV_PROBLEM = [
  /Tests\s+no tests/i,
  /No test files found/i,
  /Failed to load/i,
  /is not a valid Win32 application/i,
  /Cannot find (module|package)/i,
  /Failed to resolve import/i,
];

/** `ESC` (27) — built, because a literal control character is not written into a regular expression */
const ESC = String.fromCharCode(27);

/** The colour codes of the terminal (a captured output carries them) */
const COLOUR = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');

/**
 * A line that belongs to an assertion: its message, or a line of the diff it
 * prints (`+` / `-` in front of it).
 */
const OF_AN_ASSERTION = /^\s*(?:[+-]\s?|AssertionError:)/;

/**
 * Does the output say that the suite did not run?
 *
 * @param {string} out the whole output of the run (stdout and stderr)
 * @returns {boolean}
 */
export function isEnvProblem(out) {
  const lines = out
    .replace(COLOUR, '')
    .split(/\r?\n/)
    .filter((line) => !OF_AN_ASSERTION.test(line));
  const text = lines.join('\n');
  return ENV_PROBLEM.some((re) => re.test(text));
}
