import type {RoutePiece} from './evaluateUrls';

/**
 * Turns Django route syntax into a readable path:
 * `^(?P<organization_id_or_slug>[^/]+)/releases/$` → `{organization_id_or_slug}/releases/`
 * and `<uuid:workflow_run_id>/` → `{workflow_run_id}/`.
 */
export function prettyPiece(piece: RoutePiece): string {
  if (piece.syntax === 'path') {
    return piece.route.replace(/<(?:[^:>]+:)?([^>]+)>/g, '{$1}');
  }
  let out = '';
  const route = piece.route.replace(/^\^/, '').replace(/\$$/, '');
  for (let i = 0; i < route.length; i++) {
    const ch = route[i];
    if (ch === '(') {
      const end = matchingParen(route, i);
      const group = route.slice(i, end + 1);
      const named = /^\(\?P<([^>]+)>/.exec(group);
      if (named) {
        out += `{${named[1]}}`;
      } else {
        // `(?:issues|groups)` reads fine as `(issues|groups)`.
        out += '(' + prettyPiece({route: group.slice(group.startsWith('(?:') ? 3 : 1, -1), syntax: 'regex'}) + ')';
      }
      i = end;
      if (route[i + 1] === '?') {
        out += '?';
        i++;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < route.length) {
      out += route[i + 1];
      i++;
      continue;
    }
    if (ch === '?' && out.endsWith('/')) {
      // `/?` — an optional trailing slash.
      continue;
    }
    out += ch;
  }
  return out;
}

function matchingParen(text: string, start: number): number {
  let depth = 0;
  let inClass = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
    } else if (inClass) {
      inClass = ch !== ']';
    } else if (ch === '[') {
      inClass = true;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return text.length - 1;
}

export function prettyPath(prefix: string, pieces: RoutePiece[]): string {
  return prefix + pieces.map(prettyPiece).join('');
}

/** Path segments for the tree; a trailing slash does not add an empty segment. */
export function pathSegments(path: string): string[] {
  const segments: string[] = [];
  let current = '';
  let braces = 0;
  let parens = 0;
  for (const ch of path) {
    if (ch === '{') {
      braces++;
    } else if (ch === '}') {
      braces--;
    } else if (ch === '(') {
      parens++;
    } else if (ch === ')') {
      parens--;
    }
    if (ch === '/' && braces === 0 && parens === 0) {
      if (current) {
        segments.push(current);
      }
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) {
    segments.push(current);
  }
  return segments;
}
