/** The sentences of a run that did not happen (the mutation runner looks for them in the output of vitest). */
export declare const ENV_PROBLEM: readonly RegExp[];

/**
 * Does the output say that the suite did not run?
 * The message of an assertion and the lines of the diff it prints are left
 * out: they quote the product, and that says nothing about the run.
 */
export declare function isEnvProblem(out: string): boolean;
