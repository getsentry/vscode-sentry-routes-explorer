export type TokenType = 'name' | 'number' | 'string' | 'op' | 'newline' | 'indent' | 'dedent' | 'eof';

export interface Token {
  type: TokenType;
  value: string;
  /** 0-based */
  line: number;
  /** For strings: the lowercase prefix, eg `r`, `f`, `rf`. */
  prefix?: string;
}

const OPERATORS = [
  '**=', '//=', '>>=', '<<=', '...',
  '->', ':=', '**', '//', '<<', '>>', '<=', '>=', '==', '!=',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '@=',
  '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '@', '=',
  '+', '-', '*', '/', '%', '&', '|', '^', '~', '<', '>', '!',
];

const NAME_START = /[A-Za-z_À-￿]/;
const NAME_PART = /[A-Za-z0-9_À-￿]/;
const STRING_PREFIX = /^(?:[rRbBuUfF]|[rR][bBfF]|[bBfF][rR])?(?='|")/;

/**
 * A tokenizer for the parts of Python that URL modules and endpoint classes
 * use. Newlines inside brackets are dropped, so a `newline` token always ends
 * a logical line and statement parsing can resync on it after an error.
 */
export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const indents = [0];
  let depth = 0;
  let line = 0;
  let i = 0;
  let atLineStart = true;
  const n = source.length;

  const push = (type: TokenType, value: string, tokenLine = line, prefix?: string) => {
    tokens.push(prefix === undefined ? {type, value, line: tokenLine} : {type, value, line: tokenLine, prefix});
  };

  while (i < n) {
    if (atLineStart && depth === 0) {
      let col = 0;
      let j = i;
      while (j < n && (source[j] === ' ' || source[j] === '\t' || source[j] === '\f')) {
        col += source[j] === '\t' ? 8 - (col % 8) : 1;
        j++;
      }
      // Blank and comment-only lines carry no indentation meaning.
      if (j >= n || source[j] === '\n' || source[j] === '\r' || source[j] === '#') {
        i = j;
        while (i < n && source[i] !== '\n') {
          i++;
        }
        if (i < n) {
          i++;
          line++;
        }
        continue;
      }
      i = j;
      atLineStart = false;
      if (col > indents[indents.length - 1]) {
        indents.push(col);
        push('indent', '');
      } else {
        while (col < indents[indents.length - 1]) {
          indents.pop();
          push('dedent', '');
        }
      }
    }

    const ch = source[i];

    if (ch === '\n') {
      if (depth === 0) {
        push('newline', '');
        atLineStart = true;
      }
      line++;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f') {
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < n && source[i] !== '\n') {
        i++;
      }
      continue;
    }
    if (ch === '\\' && (source[i + 1] === '\n' || (source[i + 1] === '\r' && source[i + 2] === '\n'))) {
      i += source[i + 1] === '\n' ? 2 : 3;
      line++;
      continue;
    }

    const rest = source.slice(i, i + 3);
    const prefixMatch = NAME_START.test(ch) || ch === '"' || ch === "'" ? STRING_PREFIX.exec(source.slice(i, i + 3)) : null;
    if (prefixMatch) {
      const prefix = prefixMatch[0].toLowerCase();
      const startLine = line;
      i += prefixMatch[0].length;
      const quote = source[i];
      const triple = source.slice(i, i + 3) === quote.repeat(3);
      const delim = triple ? quote.repeat(3) : quote;
      i += delim.length;
      const isRaw = prefix.includes('r');
      let value = '';
      while (i < n) {
        if (source.startsWith(delim, i)) {
          i += delim.length;
          break;
        }
        const c = source[i];
        if (c === '\\' && i + 1 < n) {
          const next = source[i + 1];
          if (next === '\n') {
            line++;
          }
          value += isRaw ? c + next : unescape(next);
          i += 2;
          continue;
        }
        if (c === '\n') {
          if (!triple) {
            break;
          }
          line++;
        }
        value += c;
        i++;
      }
      push('string', value, startLine, prefix);
      continue;
    }

    if (NAME_START.test(ch)) {
      let j = i + 1;
      while (j < n && NAME_PART.test(source[j])) {
        j++;
      }
      push('name', source.slice(i, j));
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(source[j])) {
        j++;
      }
      push('number', source.slice(i, j));
      i = j;
      continue;
    }

    const op = OPERATORS.find(candidate => rest.startsWith(candidate));
    if (op) {
      if (op === '(' || op === '[' || op === '{') {
        depth++;
      } else if (op === ')' || op === ']' || op === '}') {
        depth = Math.max(0, depth - 1);
      }
      push('op', op);
      i += op.length;
      continue;
    }

    // Unknown character: skip it rather than fail the whole file.
    i++;
  }

  if (!atLineStart) {
    push('newline', '');
  }
  while (indents.length > 1) {
    indents.pop();
    push('dedent', '');
  }
  push('eof', '');
  return tokens;
}

function unescape(ch: string): string {
  switch (ch) {
    case 'n':
      return '\n';
    case 't':
      return '\t';
    case 'r':
      return '\r';
    case '0':
      return '\0';
    case '\n':
      return '';
    default:
      // `\d`, `\.` etc. stay as written, which is what Python does for unknown escapes.
      return ch === '\\' || ch === "'" || ch === '"' ? ch : '\\' + ch;
  }
}
