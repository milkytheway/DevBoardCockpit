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
 * → The verdict is **the summary line, not the sentences of the output**: a
 *   suite that ran announces a `Tests` summary with numbers in it
 *   (`Tests  1 failed | 5 passed (6)`); a suite that did not run has no such
 *   line. No sentence of the output can take that decision away from the
 *   summary, and no missing sentence can fake it.
 * → Found on 2026-12-06: the break of M55 turned its test red as it should;
 *   the assertion printed the whole CSP script, a comment and a log sentence
 *   of that script say "failed to load" — and the runner read the quoted
 *   source as "the suite did not run" and refused to judge the guard. The
 *   filter of the diff lines caught it here — and on the runner of CI #16
 *   the same day, a sentence of the product reached the detector **outside**
 *   a `+`/`-` line, and the guard went unjudged again. Hence the summary.
 * → `ENV_PROBLEM` stays for the **message**: when a run has no summary, it
 *   names the sentence that vitest uses for the known kinds of "did not
 *   run" (a module that does not match the platform, a test file that is
 *   not there, an import that does not resolve).
 */

/** The sentences of a run that did not happen (for the message — the verdict itself is the summary) */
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
 * prints (`+` / `-` in front of it). A command that is not a test run has no
 * summary, and there the sentences are still read — with these lines left
 * out, because they quote the product.
 */
const OF_AN_ASSERTION = /^\s*(?:[+-]\s?|AssertionError:)/;

/**
 * The summary of a run that executed tests (`Tests  1 failed | 5 passed (6)`,
 * `Tests  6 passed (6)`). A run that never got there has no numbers after
 * the word — "Tests  no tests" included.
 */
const RAN_SUMMARY = /^\s*Tests\s+\d/m;

/**
 * Did the suite run at all?
 *
 * @param {string} out the whole output of the run (stdout and stderr)
 * @returns {boolean}
 */
export function ranTheSuite(out) {
  return RAN_SUMMARY.test(out.replace(COLOUR, ''));
}

/**
 * The sentence of the output that names why a run did not happen (for the
 * message of the runner — the verdict itself is `ranTheSuite`).
 *
 * @param {string} out the whole output of the run (stdout and stderr)
 * @returns {string} like `/Failed to load/ — "Error: Failed to load url …"`, or `''`
 */
export function envProblemSentence(out) {
  const lines = out.replace(COLOUR, '').split(/\r?\n/);
  for (const pattern of ENV_PROBLEM) {
    const line = lines.find((candidate) => pattern.test(candidate));
    if (line !== undefined) {
      return `${pattern} — ${JSON.stringify(line.trim().slice(0, 160))}`;
    }
  }
  return '';
}

/**
 * Does the output say that the suite did not run?
 *
 * A **test run** is judged by its summary: one with a `Tests` line ran, and
 * no sentence of its output can say otherwise; one without the line never
 * got to its verdict (it crashed, it found no test files, a module did not
 * load) — an environment problem, whatever its sentences say.
 *
 * A command that is **not a test run** (a build, for example — M7 runs one)
 * has no summary to read. There the sentences decide, with the lines of an
 * assertion left out: they quote the product, and that says nothing about
 * the run.
 *
 * @param {string} out the whole output of the run (stdout and stderr)
 * @param {boolean} isTestRun whether the command runs vitest
 * @returns {boolean}
 */
export function isEnvProblem(out, isTestRun = true) {
  if (isTestRun) return !ranTheSuite(out);
  const lines = out
    .replace(COLOUR, '')
    .split(/\r?\n/)
    .filter((line) => !OF_AN_ASSERTION.test(line));
  return ENV_PROBLEM.some((re) => re.test(lines.join('\n')));
}
