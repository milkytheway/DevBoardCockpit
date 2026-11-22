import { describe, it, expect } from 'vitest';
import { projectRunStatus, workflowReasonOf } from '../../../src/main/cards/workflow-view';
import { AppError } from '../../../src/shared/errors';
import type { WorkflowRunStatus } from '../../../src/main/workflows/service';

/**
 * The workflow state as the card sees it (**a reduced projection**).
 *
 * What this layer defends against (V3-M7):
 *
 * The state on the host side is **very complete**: `outputs` (**the paths**),
 * `inputs` (**the argument values**), the `role` of every step (**which
 * machine**), the `detail` (**an explanation in words**), the `value` (**the
 * content of the file**).
 *
 * → A card is **an arbitrary web page written by an AI**, so **the less it
 *   gets, the safer it is**.
 *
 * → Therefore the criterion is: **not one of those fields may be there after
 *   the projection**.
 */
function fullStatus(): WorkflowRunStatus {
  return {
    runId: 'wf-abc12345',
    workflowId: 'demo.run',
    state: 'failed',
    stages: [
      {
        stepId: 'compile',
        kind: 'exec',
        role: 'build',
        ok: false,
        verified: false,
        reason: 'readback_mismatch',
        detail: 'the command returned a non-zero code (the guest directory /home/alientek/build)',
        value: 'the whole output',
        audit_id: 'audit-1',
        at: 1000,
        durationMs: 12,
      },
    ],
    current: { stepId: 'compile', kind: 'exec', at: 1000 },
    outputs: { artifacts: '/home/alientek/build/01-hello/hello.ko' },
    inputs: { build_dir: '/home/alientek/build' },
    ok: false,
    reason: 'readback_mismatch',
    startedAt: 900,
  };
}

describe('the workflow state as it is given to a card (V3-M7)', () => {
  it('**every step keeps only the few fields the contract names**', () => {
    const view = projectRunStatus(fullStatus());
    const stage = view.stages[0] as unknown as Record<string, unknown>;
    expect(Object.keys(stage).sort()).toEqual(['kind', 'ok', 'reason', 'stepId', 'verified']);
  });

  it('**not a single path / output value / role / detail / audit id is given**', () => {
    const view = projectRunStatus(fullStatus()) as unknown as Record<string, unknown>;
    const serialized = JSON.stringify(view);
    // **the path**
    expect(serialized).not.toContain('/home/alientek');
    // **the machine of the role**
    expect(serialized).not.toContain('build');
    // **the audit id**
    expect(serialized).not.toContain('audit-1');
    // **the top level does not give outputs / inputs either**
    expect(view['outputs']).toBeUndefined();
    expect(view['inputs']).toBeUndefined();
  });

  it('**`current` does not carry a role either** (that is the topology)', () => {
    const view = projectRunStatus(fullStatus());
    expect(Object.keys(view.current ?? {}).sort()).toEqual(['at', 'kind', 'stepId']);
  });

  it('**everything that has to be given is given** (the run id, the state, the timeline)', () => {
    const view = projectRunStatus(fullStatus());
    expect(view.runId).toBe('wf-abc12345');
    expect(view.workflowId).toBe('demo.run');
    expect(view.state).toBe('failed');
    expect(view.stages).toHaveLength(1);
    expect(view.stages[0]?.reason).toBe('readback_mismatch');
    expect(view.stages[0]?.ok).toBe(false);
  });
});

/**
 * The reason codes on the card side — **the code decides** ✓.
 *
 * → Before this version the classification **read the message** ✗
 *   (`'no such workflow pack'` ✓ · `'is running'` ✓ …) → that is exactly
 *   the "guessing by prose" the design record takes away ✓ (§2·the
 *   anti-goal ✓) → the wording of the host is free to change ✓ → the card
 *   keeps its branch ✓.
 */
describe('the reason codes of a failed workflow on the card side (**closed**)', () => {
  it('**the code decides** (**the wording is free**)', () => {
    expect(workflowReasonOf(new AppError('not_found', 'no such workflow pack: demo.run'))).toBe('not_found');
    expect(workflowReasonOf(new AppError('denied', 'not authorized'))).toBe('denied');
    expect(workflowReasonOf(new AppError('CONN_BUSY', 'is running'))).toBe('busy');
    expect(workflowReasonOf(new AppError('IPC_INVALID_PAYLOAD', 'the parameter is wrong'))).toBe('invalid_params');
  });

  it('**the same code with two different wordings gives the same reason** (**the wording is not read**)', () => {
    // ⚠️ **This is the guard against the regression** ✓
    // → The host may reword its messages any time ✓ → the card may not
    //   notice ✓ (before this version the wording WAS the classification ✗)
    const first = workflowReasonOf(new AppError('not_found', 'no such workflow pack: demo.run'));
    const second = workflowReasonOf(new AppError('not_found', 'the workflow pack demo.run does not exist'));
    expect(first).toBe(second);
    expect(first).toBe('not_found');
  });

  it('**a code outside the four → failed**', () => {
    expect(workflowReasonOf(new AppError('CONN_TIMEOUT', 'the handshake timed out'))).toBe('failed');
    expect(workflowReasonOf(new AppError('SSH_HOST_UNREACHABLE', 'the host is unreachable'))).toBe('failed');
  });

  it('**something that is not an AppError → failed** (**the wording may not be read**)', () => {
    // → The old wording of the host used to say "no such workflow pack" ✓
    //   → a plain `Error` with that wording is **not** classified any more ✓
    expect(workflowReasonOf(new Error('no such workflow pack: demo.run'))).toBe('failed');
    expect(workflowReasonOf('not_found')).toBe('failed');
    expect(workflowReasonOf(undefined)).toBe('failed');
  });

  it('**the "not approved" outcome is gone** (**there is no `not_approved` code**)', () => {
    expect(workflowReasonOf(new Error('this workflow pack has not been approved'))).toBe('failed');
  });

  it('**the original wording may not leak to the card**', () => {
    const reason = workflowReasonOf(new AppError('CONN_TIMEOUT', 'the path /etc/passwd cannot be opened'));
    expect(reason).toBe('failed');
    expect(reason).not.toContain('/etc');
  });

  it('**the reason codes are closed** (**just those** — **there may be no `not_approved`**)', () => {
    const codes = new Set<string>();
    for (const code of ['not_found', 'denied', 'CONN_BUSY', 'IPC_INVALID_PAYLOAD', 'CONN_TIMEOUT'] as const) {
      codes.add(workflowReasonOf(new AppError(code, 'whatever the host said')));
    }
    expect([...codes].sort()).toEqual([
      'busy',
      'denied',
      'failed',
      'invalid_params',
      'not_found',
    ]);
  });
});
