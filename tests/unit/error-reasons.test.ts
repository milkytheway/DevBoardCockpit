import { describe, it, expect } from 'vitest';
import { REASON_TO_CODE, codeForReason, reasonDetail } from '../../src/shared/error-reasons';
import { ERROR_CODES } from '../../src/shared/errors';

describe('codeForReason', () => {
  it('the reasons that coincide with the contract keep the contract name', () => {
    expect(codeForReason('not_found')).toBe('not_found');
    expect(codeForReason('denied')).toBe('denied');
    expect(codeForReason('timeout')).toBe('timeout');
    expect(codeForReason('device_absent')).toBe('device_absent');
  });

  it('the free-form reasons of the workflow / card / MCP layers land in the one code space', () => {
    expect(codeForReason('invalid_params')).toBe('IPC_INVALID_PAYLOAD');
    expect(codeForReason('busy')).toBe('CONN_BUSY');
    expect(codeForReason('serial_busy')).toBe('PORT_BUSY');
    expect(codeForReason('service_down')).toBe('CONN_CLOSED');
  });

  it('a reason that is not in the table lands on UNCLASSIFIED — not on INTERNAL', () => {
    // → INTERNAL means "not an AppError" → putting a workflow's
    //   unknown_method in there throws away the only useful information the
    //   agent has.
    expect(codeForReason('unknown_method')).toBe('UNCLASSIFIED');
    expect(codeForReason('quota_exceeded')).toBe('UNCLASSIFIED');
    expect(codeForReason('something nobody has heard of')).toBe('UNCLASSIFIED');
  });

  it('the table holds nothing that is not a code of the code table', () => {
    for (const [reason, code] of Object.entries(REASON_TO_CODE)) {
      expect(ERROR_CODES, `the reason "${reason}" maps to a code that does not exist`).toContain(code);
    }
  });
});

describe('reasonDetail', () => {
  it('the original reason is kept — the code alone does not say what the tool said', () => {
    const detail = reasonDetail('unknown_method', { stepId: 'compile' });
    expect(detail.reason).toBe('unknown_method');
    expect(detail.source).toBe('generic');
    expect(detail['stepId']).toBe('compile');
  });
});
