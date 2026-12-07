import {NodeClient, Scope, defaultStackParser, getDefaultIntegrations, makeNodeTransport} from '@sentry/node';
import * as vscode from 'vscode';

const SENTRY_DSN = 'https://0d27f64e4d7a183c4ef12ce5ce2d0d12@o1.ingest.us.sentry.io/4512561753948160';
const EXTENSION_ID = 'getsentry.sentry-routes-explorer';
const SETTING = 'sentry-routes-explorer.allowSendingDiagnostics';

let client: NodeClient | undefined;
let scope: Scope | undefined;

function diagnosticsAllowed(): boolean {
  return vscode.workspace.getConfiguration().get<boolean>(SETTING, true) && vscode.env.isTelemetryEnabled;
}

/**
 * Uses its own client and scope instead of `Sentry.init()`, because the
 * extension host is shared with other extensions and global handlers would
 * report their errors as ours.
 */
export function initializeSentry(): void {
  if (client || !diagnosticsAllowed()) {
    return;
  }
  const version: string = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON?.version ?? 'unknown';
  // CI writes the release version into package.json; a local build stays 0.0.0.
  const environment = version === '0.0.0' ? 'development' : 'production';
  const integrations = getDefaultIntegrations({}).filter(
    integration => !['OnUncaughtException', 'OnUnhandledRejection', 'ContextLines', 'Console'].includes(integration.name),
  );

  client = new NodeClient({
    dsn: SENTRY_DSN,
    transport: makeNodeTransport,
    stackParser: defaultStackParser,
    integrations,
    environment,
    release: `sentry-routes-explorer@${version}`,
    sendDefaultPii: false,
    beforeSend: event => (diagnosticsAllowed() ? event : null),
  });
  scope = new Scope();
  scope.setClient(client);
  client.init();
  scope.setUser({id: vscode.env.machineId});
  scope.setTags({
    'ide.type': vscode.env.appName.toLowerCase(),
    'ide.version': vscode.version,
    'extension.version': version,
  });
}

export function captureException(error: unknown, context?: Record<string, unknown>): void {
  if (!scope) {
    return;
  }
  scope.captureException(error, context ? {captureContext: {contexts: {details: context}}} : undefined);
}

/** Reports a command's failure and rethrows so VS Code still shows it. */
export function reportErrors<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => R {
  return (...args: A) => {
    try {
      const result = fn(...args);
      if (result instanceof Promise) {
        return result.catch(error => {
          captureException(error, {command: name});
          throw error;
        }) as R;
      }
      return result;
    } catch (error) {
      captureException(error, {command: name});
      throw error;
    }
  };
}

export async function flushSentry(): Promise<void> {
  await client?.flush(2000);
}
