class AssertionError extends Error {
  actual: unknown;
  expected: unknown;
  operator: string;

  constructor(opts: {actual: unknown; expected: unknown; operator: string; message?: string}) {
    super(
      opts.message ||
        `Expected ${JSON.stringify(opts.actual)} ${opts.operator} ${JSON.stringify(opts.expected)}`
    );
    this.name = 'AssertionError';
    this.actual = opts.actual;
    this.expected = opts.expected;
    this.operator = opts.operator;
  }
}

export function strictEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T {
  if (actual !== expected) {
    throw new AssertionError({actual, expected, operator: '===', message});
  }
}

/**
 * Kept for parity with the node:assert API so tests can swap between them.
 * @public
 */
export function notStrictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (actual === expected) {
    throw new AssertionError({actual, expected, operator: '!==', message});
  }
}

function _deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (
      !_deepEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key]
      )
    ) {
      return false;
    }
  }
  return true;
}

export function deepStrictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (!_deepEqual(actual, expected)) {
    throw new AssertionError({actual, expected, operator: 'deepStrictEqual', message});
  }
}

export function ok(value: unknown, message?: string): asserts value {
  if (!value) {
    throw new AssertionError({actual: value, expected: true, operator: '==', message});
  }
}
