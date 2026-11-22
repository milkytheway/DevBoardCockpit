/**
 * The mapping from the free-form `reason` of the other layers into the one
 * error-code space.
 *
 * ── Why this table exists ──
 *
 * → The workflow layer, the card side and the MCP side all report a failure
 *   as a **short string** ✓ (`failed` / `invalid_params` / `denied` / … ✓) →
 *   each of them had its own vocabulary ✓ → an agent that saw three
 *   vocabularies had to translate between them ✓.
 * → So every one of those reasons goes through **this one table** ✓ and
 *   comes out as an `ErrorCode` ✓ — the same handle the connection failures
 *   use ✓.
 *
 * ── The rules ──
 *
 * | Rule | Why |
 * |---|---|
 * | A reason that coincides with a reason table of the contract keeps the contract's name | the AI must not get two dialects (`docs/spec/01` §2.1.1 for the reading reasons ✓ · `denied` is the action reason of `docs/spec/04` §4.1 ✓) |
 * | A reason that has no entry lands on `UNCLASSIFIED` | `INTERNAL` means "not an AppError" — putting a workflow's `unknown_method` in there throws away the only useful information the agent has |
 * | **The original reason is kept in the detail** | the code alone does not say what the tool actually said |
 *
 * → It is **pure data** ✓ and it has a unit test ✓ (the design record
 *   §5 ✓).
 */

import type { ErrorCode } from './errors';

/**
 * The reason → code table.
 *
 * → The keys are the reasons the layers actually use ✓ (the workflow layer ✓
 *   · the card side ✓ · the MCP side ✓ · the tag reasons ✓).
 */
export const REASON_TO_CODE: Readonly<Record<string, ErrorCode>> = {
  /* ── the contract's own reason names (they keep their name) ── */
  not_found: 'not_found',
  denied: 'denied',
  timeout: 'timeout',
  device_absent: 'device_absent',
  /* ── the reasons of the workflow / card / MCP layers ── */
  invalid_params: 'IPC_INVALID_PAYLOAD',
  invalid: 'IPC_INVALID_PAYLOAD',
  busy: 'CONN_BUSY',
  link_busy_terminal: 'CONN_BUSY',
  serial_busy: 'PORT_BUSY',
  service_down: 'CONN_CLOSED',
  parse_error: 'UNCLASSIFIED',
  out_of_domain: 'UNCLASSIFIED',
  serial_not_configured: 'SERIAL_PORT_NOT_FOUND',
  board_not_connected: 'device_absent',
  boot_log_failed: 'UNCLASSIFIED',
  /* ── the kinds of the board-setup wizard ✓ (the wizard does not use the
        reason vocabulary of the other layers ✓ — it has its own four ✓) ── */
  'port-unopenable': 'UNCLASSIFIED',
  'no-reply': 'CONN_TIMEOUT',
  'connection-dead': 'CONN_CLOSED',
  'connection-failed': 'CONN_OPEN_FAILED',
};

/**
 * The code a reason belongs to.
 *
 * @param reason the free-form reason of the layer
 * @returns the code — `UNCLASSIFIED` when the reason is not in the table
 */
export function codeForReason(reason: string): ErrorCode {
  return REASON_TO_CODE[reason] ?? 'UNCLASSIFIED';
}

/**
 * The detail that belongs to a reason that could not be mapped.
 *
 * → **The original reason is never thrown away** ✓ (it is the only thing
 *   the agent can act on ✓).
 */
export function reasonDetail(reason: string, extra?: Record<string, unknown>): {
  source: 'generic';
  reason: string;
  [key: string]: unknown;
} {
  return { source: 'generic', reason, ...(extra ?? {}) };
}
