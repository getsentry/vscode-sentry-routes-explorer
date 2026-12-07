import * as vscode from 'vscode';
import {analyze, type Analysis} from '../routes/analyze';
import {ModuleLoader} from '../routes/moduleLoader';
import {captureException} from '../utils/sentry';

export const ROOT_MARKER = 'src/sentry/api/urls.py';
const REFRESH_DELAY_MS = 300;

export interface RootAnalysis {
  root: vscode.Uri;
  analysis: Analysis;
}

class RootState {
  loader: ModuleLoader;
  analysis?: Promise<Analysis>;

  constructor(public root: vscode.Uri) {
    this.loader = this.createLoader();
  }

  createLoader(): ModuleLoader {
    return new ModuleLoader({read: relPath => readText(vscode.Uri.joinPath(this.root, relPath))});
  }
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

/**
 * Owns one analysis per workspace folder that contains Sentry's API urls,
 * and re-runs it when a file it read, or any `urls.py`, changes.
 */
export default class RouteStore implements vscode.Disposable {
  private roots = new Map<string, RootState>();
  private emitter = new vscode.EventEmitter<void>();
  private disposables: vscode.Disposable[] = [this.emitter];
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private ready: Promise<void>;

  readonly onDidChange = this.emitter.event;

  constructor(private output: vscode.OutputChannel) {
    this.ready = this.findRoots();
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.ready = this.findRoots().then(() => this.emitter.fire());
      }),
    );
  }

  register(): vscode.Disposable[] {
    const watcher = vscode.workspace.createFileSystemWatcher('**/{*.py,CODEOWNERS}');
    const onFile = (uri: vscode.Uri) => this.onFileChanged(uri);
    return [watcher, watcher.onDidChange(onFile), watcher.onDidCreate(onFile), watcher.onDidDelete(onFile), this];
  }

  async getAnalyses(): Promise<RootAnalysis[]> {
    await this.ready;
    const results: RootAnalysis[] = [];
    for (const state of this.roots.values()) {
      state.analysis ??= this.run(state);
      try {
        results.push({root: state.root, analysis: await state.analysis});
      } catch (err) {
        captureException(err, {context: 'analyze'});
        this.output.appendLine(`Failed to analyze ${state.root.fsPath}: ${err instanceof Error ? err.stack : String(err)}`);
      }
    }
    return results;
  }

  /** Drops every cached parse, for when the cache may be stale. */
  refreshAll(): void {
    for (const state of this.roots.values()) {
      state.loader = state.createLoader();
      state.analysis = undefined;
    }
    this.emitter.fire();
  }

  private async findRoots(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const next = new Map<string, RootState>();
    for (const folder of folders) {
      const marker = vscode.Uri.joinPath(folder.uri, ROOT_MARKER);
      if ((await readText(marker)) !== undefined) {
        next.set(folder.uri.toString(), this.roots.get(folder.uri.toString()) ?? new RootState(folder.uri));
      }
    }
    this.roots = next;
  }

  private onFileChanged(uri: vscode.Uri): void {
    let changed = false;
    for (const state of this.roots.values()) {
      const prefix = state.root.path.endsWith('/') ? state.root.path : state.root.path + '/';
      if (uri.scheme !== state.root.scheme || !uri.path.startsWith(prefix)) {
        continue;
      }
      const relPath = uri.path.slice(prefix.length);
      if (state.loader.isTracked(relPath) || relPath.endsWith('urls.py') || relPath === '.github/CODEOWNERS') {
        state.loader.invalidate(relPath);
        state.analysis = undefined;
        changed = true;
      }
    }
    if (changed) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.emitter.fire(), REFRESH_DELAY_MS);
    }
  }

  private async run(state: RootState): Promise<Analysis> {
    const started = Date.now();
    const analysis = await analyze(state.loader, relPath => readText(vscode.Uri.joinPath(state.root, relPath)));
    const unresolved = analysis.routes.filter(route => !route.endpoint);
    this.output.appendLine(
      `${state.root.fsPath}: ${analysis.urlModules.length} URL modules, ${analysis.routes.length} routes, ` +
        `${unresolved.length} without an endpoint, ${analysis.problems.length} problems (${Date.now() - started}ms)`,
    );
    for (const route of unresolved) {
      this.output.appendLine(`  ${route.path}: ${route.problem}`);
    }
    for (const problem of analysis.problems) {
      this.output.appendLine(`  ${problem.location.path}:${problem.location.line + 1}: ${problem.message}`);
    }
    return analysis;
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    this.disposables.forEach(d => d.dispose());
  }
}
