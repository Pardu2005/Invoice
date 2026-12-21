import { describe, expect, test } from 'vitest';
import { determineVerdict } from './determineVerdict';

describe('determineVerdict', () => {
  test('total-math error gives NEEDS_REVIEW', () => {
    const result = determineVerdict([
      { id: 'total-math', severity: 'error', message: 'Math error', fieldsInvolved: [] }
    ]);
    expect(result.verdict).toBe('NEEDS_REVIEW');
  });

  test('prompt-injection error gives NEEDS_REVIEW', () => {
    const result = determineVerdict([
      { id: 'prompt-injection', severity: 'error', message: 'Prompt injection detected', fieldsInvolved: [] }
    ]);
    expect(result.verdict).toBe('NEEDS_REVIEW');
  });

  test('duplicate-file error gives BLOCKED', () => {
    const result = determineVerdict([
      { id: 'duplicate-file', severity: 'error', message: 'Duplicate file detected', fieldsInvolved: [] }
    ]);
    expect(result.verdict).toBe('BLOCKED');
  });

  test('duplicate-vendor-number error gives BLOCKED', () => {
    const result = determineVerdict([
      { id: 'duplicate-vendor-number', severity: 'error', message: 'Duplicate vendor+invoice number', fieldsInvolved: [] }
    ]);
    expect(result.verdict).toBe('BLOCKED');
  });

  test('warning only gives NEEDS_REVIEW', () => {
    const result = determineVerdict([
      { id: 'low-confidence-field', severity: 'warning', message: 'Low confidence', fieldsInvolved: [] }
    ]);
    expect(result.verdict).toBe('NEEDS_REVIEW');
  });

  test('nothing gives SAFE_TO_APPROVE', () => {
    const result = determineVerdict([]);
    expect(result.verdict).toBe('SAFE_TO_APPROVE');
  });

  test('unknown error id gives NEEDS_REVIEW', () => {
    const result = determineVerdict([
      { id: 'UNKNOWN_ERROR', severity: 'error', message: 'Unknown error', fieldsInvolved: [] }
    ]);
    expect(result.verdict).toBe('NEEDS_REVIEW');
  });
});