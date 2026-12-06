import { describe, it, expect } from 'vitest';
import { isEnvProblem } from '../../scripts/mutation-env.mjs';
/**
 * **"The suite did not run" is not "a test turned red"** — the mutation
 * runner has to tell the two apart (`scripts/mutation-env.mjs`).
 *
 * → After a mutation the suite can also fail to *load* (a native module that
 *   does not match the platform): vitest exits non-zero, and that is not a
 *   failed guard. Reporting both as "a sham" misleads in exactly the opposite
 *   direction — and a guard that failed can be read as an environment
 *   problem just as easily.
 * → Found on 2026-12-06: the break of M55 turned its test red as it should,
 *   the assertion printed the whole CSP script, and a comment and a log
 *   sentence of that script say "failed to load" → the runner read the
 *   quoted source as "the suite did not run" and refused to judge the guard.
 *   **An assertion that quotes the product says nothing about the run.**
 * → Found again on the runner of CI #16 the same day, in a form the filter
 *   of the diff lines did not catch: a sentence of the product reached the
 *   detector outside a `+`/`-` line. **The verdict is the summary line, not
 *   the sentences of the output**: a suite that ran announces a "Tests"
 *   summary with numbers in it; a suite that did not run has no such line —
 *   no sentence of the output can take that decision away from the summary,
 *   and no missing sentence can fake it.
 */

/** A test file that could not be loaded, as vitest prints it */
const NOT_LOADED = [
  ' FAIL  tests/unit/x.test.ts [ tests/unit/x.test.ts ]',
  "Error: Failed to load url tests/unit/x.test.ts (resolved id: tests/unit/x.test.ts) in C:\\repo\\tests\\unit\\x.test.ts. Does the file exist?",
].join('\n');

/** The red of M55, shortened to its shape: an assertion, then the source it quotes */
const ASSERTION_QUOTING_SOURCE = [
  ' FAIL  tests/unit/cards/csp-script.test.ts > the script that listens for the CSP violations',
  "AssertionError: expected '/* cockpit-csp:v1 */\\n(function () {\\n…' to contain 'addEventListener(\\'securitypolicyviol…'",
  '- Expected',
  '+ Received',
  '',
  '+     // A resource that failed to load (a missing card.js is the other classic',
  "+       reportUncaught('uncaught: resource failed to load — ' + String(target.src || target.href));",
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 5 passed (6)',
].join('\n');

describe('isEnvProblem', () => {
  it('a suite that did not run is recognised — every sentence vitest uses', () => {
    expect(isEnvProblem(NOT_LOADED)).toBe(true);
    expect(isEnvProblem('No test files found, exiting with code 1')).toBe(true);
    expect(isEnvProblem('      Tests  no tests')).toBe(true);
    expect(isEnvProblem("Error: Cannot find module 'y'\nRequire stack:")).toBe(true);
    expect(isEnvProblem('Error: Failed to resolve import "z" from "tests/unit/x.test.ts". Does the file exist?')).toBe(true);
    expect(
      isEnvProblem('Error: C:\\repo\\node_modules\\p\\build\\Release\\p.node is not a valid Win32 application.'),
    ).toBe(true);
  });

  it('the colour codes of the output do not hide it', () => {
    const coloured = `\u001b[41m\u001b[1m FAIL \u001b[41m\u001b[1m\u001b[37mtests/unit/x.test.ts\u001b[39m\u001b[22m > x\u001b[0m\n\u001b[31m\u001b[1mError\u001b[22m\u001b[39m: Failed to load url tests/unit/x.test.ts in C:\\repo\\tests\\unit\\x.test.ts. Does the file exist?\u001b[0m`;
    expect(isEnvProblem(coloured)).toBe(true);
  });

  it('a test that turned red is not one — an assertion quotes the source, and a sentence of the product may say "failed to load"', () => {
    expect(isEnvProblem(ASSERTION_QUOTING_SOURCE)).toBe(false);
  });

  it('a sentence of the product outside a diff line (as on the runner of CI #16) is still not one — the summary ran', () => {
    const out = [
      ' × a resource that failed to load is reported 2ms',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed | 5 passed (6)',
    ].join('\n');
    expect(isEnvProblem(out)).toBe(false);
  });

  it('an assertion and its diff, coloured, do not hide that the suite ran', () => {
    const coloured = [
      '\u001b[31m\u001b[1mAssertionError\u001b[22m\u001b[39m: expected x to contain y',
      '\u001b[32m-\u001b[39m Expected',
      '\u001b[32m+\u001b[39m Received',
      '\u001b[32m+\u001b[39m     // A resource that failed to load\u001b[39m',
      '\u001b[32m+\u001b[39m       reportUncaught(\u001b[32m"uncaught: resource failed to load"\u001b[39m);\u001b[39m',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed (1)',
    ].join('\n');
    expect(isEnvProblem(coloured)).toBe(false);
  });

  it('an output that stops before the summary is an environment problem (the run never got to its verdict)', () => {
    expect(isEnvProblem(' FAIL  tests/unit/x.test.ts > some test\nError: something exploded mid-run')).toBe(true);
  });

  it('a suite that did not run is still recognised when an assertion is quoted above it', () => {
    const out = [
      "AssertionError: expected 'failed to load' to contain 'x'",
      NOT_LOADED,
    ].join('\n');
    expect(isEnvProblem(out)).toBe(true);
  });

  it('a green run is not one', () => {
    expect(isEnvProblem(' Test Files  1 passed (1)\n      Tests  6 passed (6)')).toBe(false);
  });

  // ── A check that is not a test run (the build of M7, for example) has no
  //    "Tests" summary — there the sentences decide, as before ──

  /** A build that failed for the reason the guard expects (the self-check of the artefact) */
  const BUILD_FAILED_AS_EXPECTED = [
    '> devboard-cockpit@0.2.0 build',
    '✗ the build artefact self-check failed (preload = index.mjs, a sandbox preload has to be CommonJS)',
    'ERROR: "build" exited with a non-zero code',
  ].join('\n');

  it('a command that is not a test run is judged by its sentences: a self-check failure is not an environment problem', () => {
    expect(isEnvProblem(BUILD_FAILED_AS_EXPECTED, false)).toBe(false);
  });

  it('a command that is not a test run still recognises the known kinds of "did not run"', () => {
    expect(
      isEnvProblem('Error: C:\\repo\\node_modules\\p\\build\\Release\\p.node is not a valid Win32 application.', false),
    ).toBe(true);
    expect(isEnvProblem(NOT_LOADED, false)).toBe(true);
  });
});
