/** The sentences of a run that did not happen (for the message of the runner — the verdict itself is the summary). */
export declare const ENV_PROBLEM: readonly RegExp[];

/**
 * Did the suite run at all? A run that executed tests announces a `Tests`
 * summary with numbers in it; a run that never got there has no such line.
 */
export declare function ranTheSuite(out: string): boolean;

/**
 * The sentence of the output that names why a run did not happen (for the
 * message of the runner — the verdict itself is `ranTheSuite`). `''` when no
 * known sentence is there.
 */
export declare function envProblemSentence(out: string): string;

/**
 * Does the output say that the suite did not run? A **test run** is judged
 * by its `Tests` summary; a command that is not a test run (a build) has no
 * summary, and there the known sentences decide, with the lines of an
 * assertion left out.
 */
export declare function isEnvProblem(out: string, isTestRun?: boolean): boolean;
