import * as vscode from 'vscode';
import {captureException} from '../utils/sentry';

const REFRESH_DELAY_MS = 300;

export type ReadText = (relPath: string) => Promise<string | undefined>;

/** A file cache that knows which files it read. */
export interface TrackingLoader {
  isTracked(relPath: string): boolean;
  invalidate(relPath: string): void;
}

export interface Analyzer<L extends TrackingLoader, A> {
  /** For log lines and error reports. */
  name: string;
  /** A workspace folder is analyzed when it has this file. */
  marker: string;
  watchGlob: string;
  createLoader(read: ReadText): L;
  analyze(loader: L, read: ReadText): Promise<A>;
  /** Files that can change the result without having been read, eg a new `urls.py`. */
  affects(relPath: string): boolean;
  /** Lines for the output channel after each analysis. */
  summarize(analysis: A, elapsedMs: number): string[];
}

export interface RootAnalysis<A> {
  root: vscode.Uri;
  analysis: A;
}

/** What a view needs from a store. */
export interface AnalysisSource<A> {
  readonly onDidChange: vscode.Event<void>;
  getAnalyses(): Promise<Array<RootAnalysis<A>>>;
}

class RootState<L, A> {
  loader: L;
  analysis?: Promise<A>;

  constructor(
    public root: vscode.Uri,
    private createLoader: (read: ReadText) => L,
  ) {
    this.loader = this.newLoader();
  }

  // Paths come from import specifiers in workspace files, so a crafted one
  // must not reach files outside the folder.
  read: ReadText = relPath =>
    relPath.startsWith('/') || relPath.split('/').includes('..') ? Promise.resolve(undefined) : readText(vscode.Uri.joinPath(this.root, relPath));

  newLoader(): L {
    return this.createLoader(this.read);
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
 * Owns one analysis per workspace folder that has the analyzer's marker file,
 * and re-runs it when a file it read, or one it says affects it, changes.
 */
export default class AnalysisStore<L extends TrackingLoader, A> implements AnalysisSource<A>, vscode.Disposable {
  private roots = new Map<string, RootState<L, A>>();
  private emitter = new vscode.EventEmitter<void>();
  private disposables: vscode.Disposable[] = [this.emitter];
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private ready: Promise<void>;
  private rootsGeneration = 0;

  readonly onDidChange = this.emitter.event;

  constructor(
    private analyzer: Analyzer<L, A>,
    private output: vscode.OutputChannel,
  ) {
    this.ready = this.findRoots();
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.ready = this.findRoots().then(() => this.emitter.fire());
      }),
    );
  }

  register(): vscode.Disposable[] {
    const watcher = vscode.workspace.createFileSystemWatcher(this.analyzer.watchGlob);
    const onFile = (uri: vscode.Uri) => this.onFileChanged(uri);
    return [watcher, watcher.onDidChange(onFile), watcher.onDidCreate(onFile), watcher.onDidDelete(onFile), this];
  }

  async getAnalyses(): Promise<Array<RootAnalysis<A>>> {
    await this.ready;
    const results: Array<RootAnalysis<A>> = [];
    for (const state of this.roots.values()) {
      state.analysis ??= this.run(state);
      try {
        results.push({root: state.root, analysis: await state.analysis});
      } catch (err) {
        captureException(err, {context: `analyze ${this.analyzer.name}`});
        this.output.appendLine(`Failed to analyze ${this.analyzer.name} in ${state.root.fsPath}: ${err instanceof Error ? err.stack : String(err)}`);
      }
    }
    return results;
  }

  /** The loader for a folder, eg to resolve an import when a node is opened. */
  loaderFor(root: vscode.Uri): L | undefined {
    return this.roots.get(root.toString())?.loader;
  }

  /** Drops every cached parse, for when the cache may be stale. */
  refreshAll(): void {
    for (const state of this.roots.values()) {
      state.loader = state.newLoader();
      state.analysis = undefined;
    }
    this.emitter.fire();
  }

  private async findRoots(): Promise<void> {
    // Folder changes can start a pass while another is still reading markers;
    // only the newest pass has the current folder list.
    const generation = ++this.rootsGeneration;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const next = new Map<string, RootState<L, A>>();
    for (const folder of folders) {
      const key = folder.uri.toString();
      if ((await readText(vscode.Uri.joinPath(folder.uri, this.analyzer.marker))) !== undefined) {
        next.set(key, this.roots.get(key) ?? new RootState(folder.uri, read => this.analyzer.createLoader(read)));
      }
    }
    if (generation === this.rootsGeneration) {
      this.roots = next;
    }
  }

  private onFileChanged(uri: vscode.Uri): void {
    let changed = false;
    for (const state of this.roots.values()) {
      const prefix = state.root.path.endsWith('/') ? state.root.path : state.root.path + '/';
      if (uri.scheme !== state.root.scheme || !uri.path.startsWith(prefix)) {
        continue;
      }
      const relPath = uri.path.slice(prefix.length);
      if (state.loader.isTracked(relPath) || this.analyzer.affects(relPath)) {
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

  private async run(state: RootState<L, A>): Promise<A> {
    const started = Date.now();
    const analysis = await this.analyzer.analyze(state.loader, state.read);
    const [first, ...details] = this.analyzer.summarize(analysis, Date.now() - started);
    this.output.appendLine(`${state.root.fsPath}: ${first}`);
    details.forEach(line => this.output.appendLine(line));
    return analysis;
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    this.disposables.forEach(d => d.dispose());
  }
}
