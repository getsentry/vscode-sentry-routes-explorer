/**
 * Stands in for `./sentry` in the VS Code for the Web bundle. `@sentry/node`
 * needs Node built-ins such as `util` at load time, so bundling it stops the
 * extension from activating in a browser. Web sessions send no reports.
 */
export function initializeSentry(): void {}

export function captureException(_error: unknown, _context?: Record<string, unknown>): void {}

export function reportErrors<A extends unknown[], R>(_name: string, fn: (...args: A) => R): (...args: A) => R {
  return fn;
}

export async function flushSentry(): Promise<void> {}
