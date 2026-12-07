import * as assert from '../test-utils/assert';
import * as vscode from 'vscode';
import { getDisambiguatedLabel } from './getDisambiguatedLabel';

suite('getDisambiguatedLabel', () => {
  test('returns basename when uri is the only one', () => {
    const uri = vscode.Uri.parse('file:///repo/src/sentry');
    assert.strictEqual(getDisambiguatedLabel(uri, [uri]), 'sentry');
  });

  test('returns basename when all uris share a basename but only one exists', () => {
    const uri = vscode.Uri.parse('file:///repo/src/sentry');
    assert.strictEqual(getDisambiguatedLabel(uri, []), 'sentry');
  });

  test('adds parent segments until unique among colliding basenames', () => {
    const a = vscode.Uri.parse('file:///repo/src/sentry');
    const b = vscode.Uri.parse('file:///repo/.claude/worktrees/my-branch/src/sentry');

    assert.strictEqual(getDisambiguatedLabel(a, [a, b]), 'repo/src/sentry');
    assert.strictEqual(
      getDisambiguatedLabel(b, [a, b]),
      'my-branch/src/sentry',
    );
  });

  test('walks all the way to the full path when needed', () => {
    const a = vscode.Uri.parse('file:///repo-one/src/sentry');
    const b = vscode.Uri.parse('file:///repo-two/src/sentry');

    assert.strictEqual(getDisambiguatedLabel(a, [a, b]), 'repo-one/src/sentry');
    assert.strictEqual(getDisambiguatedLabel(b, [a, b]), 'repo-two/src/sentry');
  });

  test('non-colliding uris keep the bare basename even when others exist', () => {
    const a = vscode.Uri.parse('file:///repo/sentry');
    const b = vscode.Uri.parse('file:///repo/other');

    assert.strictEqual(getDisambiguatedLabel(a, [a, b]), 'sentry');
  });
});
