import * as vscode from 'vscode';

/**
 * A filter shared by the views of one kind, so narrowing one view carries to
 * the others. `contextKey` lets the title bar show a clear button while set.
 */
export default class FilterStore implements vscode.Disposable {
  private emitter = new vscode.EventEmitter<string>();
  private value = '';

  readonly onDidChange = this.emitter.event;

  constructor(private contextKey: string) {}

  get text(): string {
    return this.value;
  }

  set(text: string): void {
    this.value = text.trim();
    void vscode.commands.executeCommand('setContext', this.contextKey, this.value.length > 0);
    this.emitter.fire(this.value);
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
