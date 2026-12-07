import * as vscode from 'vscode';

const CONTEXT_KEY = 'sentryRoutesExplorer.hasFilter';

/** One filter shared by both views, so narrowing in one carries to the other. */
export default class FilterStore implements vscode.Disposable {
  private emitter = new vscode.EventEmitter<string>();
  private value = '';

  readonly onDidChange = this.emitter.event;

  get text(): string {
    return this.value;
  }

  set(text: string): void {
    this.value = text.trim();
    void vscode.commands.executeCommand('setContext', CONTEXT_KEY, this.value.length > 0);
    this.emitter.fire(this.value);
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
