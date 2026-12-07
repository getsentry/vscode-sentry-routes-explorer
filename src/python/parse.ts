import type {Arg, Expr, ListItem, Param, Stmt} from './ast';
import {tokenize, type Token} from './tokenize';

class ParseError extends Error {}

/**
 * Parses the statements that URL modules and endpoint classes use: imports,
 * assignments, `def`, `class`, `if` and `return`. Every other statement
 * becomes `other`, and a statement that fails to parse is skipped up to the
 * end of its logical line (and its block), so one odd line never loses a file.
 */
export function parseModule(source: string): Stmt[] {
  return new Parser(tokenize(source)).parseFile();
}

const COMPARE_OPS = new Set(['==', '!=', '<', '>', '<=', '>=', 'in', 'is', 'not']);
const AUGMENTED_OPS = new Set(['+=', '-=', '*=', '/=', '|=', '&=']);
const EXPR_END = new Set([')', ']', '}', ',', ':', '=', 'for', 'if', 'else', 'newline', 'eof']);

class Parser {
  private pos = 0;

  constructor(private tokens: Token[]) {}

  parseFile(): Stmt[] {
    const body: Stmt[] = [];
    while (!this.at('eof')) {
      if (this.at('newline') || this.at('indent') || this.at('dedent')) {
        this.pos++;
        continue;
      }
      body.push(this.parseStatementSafe());
    }
    return body;
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  /** Matches a token by type (`newline`, `eof`…) or by op/keyword text. */
  private at(what: string, offset = 0): boolean {
    const tok = this.peek(offset);
    if (tok.type === what) {
      return true;
    }
    return (tok.type === 'op' || tok.type === 'name') && tok.value === what;
  }

  private next(): Token {
    const tok = this.peek();
    this.pos = Math.min(this.pos + 1, this.tokens.length - 1);
    return tok;
  }

  private expect(what: string): Token {
    if (!this.at(what)) {
      const tok = this.peek();
      throw new ParseError(`Expected ${what} at line ${tok.line + 1}, found ${tok.type} ${tok.value}`);
    }
    return this.next();
  }

  private expectName(): string {
    const tok = this.peek();
    if (tok.type !== 'name') {
      throw new ParseError(`Expected name at line ${tok.line + 1}`);
    }
    this.pos++;
    return tok.value;
  }

  private parseStatementSafe(): Stmt {
    const start = this.pos;
    try {
      return this.parseStatement();
    } catch (err) {
      if (!(err instanceof ParseError)) {
        throw err;
      }
      this.pos = start;
      const line = this.peek().line;
      this.skipStatement();
      return {kind: 'other', line};
    }
  }

  /** Skips one logical line and, when it opens one, the indented block after it. */
  private skipStatement(): void {
    let last: Token | undefined;
    while (!this.at('newline') && !this.at('eof')) {
      last = this.next();
    }
    if (this.at('newline')) {
      this.next();
    }
    if (last?.type === 'op' && last.value === ':' && this.at('indent')) {
      this.skipBlock();
    }
  }

  private skipBlock(): void {
    this.expect('indent');
    let level = 1;
    while (level > 0 && !this.at('eof')) {
      const tok = this.next();
      if (tok.type === 'indent') {
        level++;
      } else if (tok.type === 'dedent') {
        level--;
      }
    }
  }

  private parseBlock(): Stmt[] {
    this.expect(':');
    if (!this.at('newline')) {
      // `if x: return y` on one line.
      const line = this.peek().line;
      const stmt = this.parseSimpleStatement();
      if (!stmt) {
        this.skipToLineEnd();
      }
      this.endStatement();
      return [stmt ?? {kind: 'other', line}];
    }
    this.expect('newline');
    this.expect('indent');
    const body: Stmt[] = [];
    while (!this.at('dedent') && !this.at('eof')) {
      if (this.at('newline')) {
        this.pos++;
        continue;
      }
      if (this.at('indent')) {
        this.skipBlock();
        continue;
      }
      body.push(this.parseStatementSafe());
    }
    if (this.at('dedent')) {
      this.next();
    }
    return body;
  }

  private endStatement(): void {
    if (this.at(';')) {
      // Rare in this codebase; the rest of the line is not needed.
      while (!this.at('newline') && !this.at('eof')) {
        this.next();
      }
    }
    if (!this.at('eof')) {
      this.expect('newline');
    }
  }

  private parseStatement(): Stmt {
    const tok = this.peek();
    if (tok.type === 'name') {
      switch (tok.value) {
        case 'def':
          return this.parseDef();
        case 'async':
          if (this.at('def', 1)) {
            this.next();
            return this.parseDef();
          }
          break;
        case 'class':
          return this.parseClass();
        case 'if':
          return this.parseIf();
        default:
          break;
      }
    }
    if (tok.type === 'op' && tok.value === '@') {
      this.skipStatement();
      return {kind: 'other', line: tok.line};
    }
    if (tok.type === 'name' && ['for', 'while', 'try', 'with', 'match', 'elif', 'else', 'except', 'finally'].includes(tok.value)) {
      this.skipStatement();
      return {kind: 'other', line: tok.line};
    }
    const stmt = this.parseSimpleStatement();
    if (!stmt) {
      this.skipStatement();
      return {kind: 'other', line: tok.line};
    }
    this.endStatement();
    return stmt;
  }

  /** Returns undefined, consuming nothing, for statements it does not model. */
  private parseSimpleStatement(): Stmt | undefined {
    const tok = this.peek();
    const line = tok.line;
    if (tok.type === 'name') {
      if (tok.value === 'import') {
        this.next();
        const module = this.parseDottedName();
        const asName = this.at('as') ? (this.next(), this.expectName()) : undefined;
        // `import a, b` is unusual in these files; keep only the first.
        this.skipToLineEnd();
        return {kind: 'import', module, asName, line};
      }
      if (tok.value === 'from') {
        return this.parseImportFrom();
      }
      if (tok.value === 'return') {
        this.next();
        if (this.at('newline') || this.at('eof') || this.at(';')) {
          return {kind: 'return', line};
        }
        return {kind: 'return', value: this.parseExprList(), line};
      }
      const next = this.peek(1);
      if (next.type === 'op' && (next.value === '=' || next.value === ':' || AUGMENTED_OPS.has(next.value))) {
        const target = this.next().value;
        if (this.at(':')) {
          this.next();
          this.parseExpr();
          if (!this.at('=')) {
            return {kind: 'other', line};
          }
        }
        const augmented = !this.at('=');
        this.next();
        const value = this.parseExprList();
        if (this.at('=')) {
          // Chained assignment: only the first target is tracked.
          this.skipToLineEnd();
        }
        return {kind: 'assign', target, value, augmented, line};
      }
    }
    return undefined;
  }

  private skipToLineEnd(): void {
    while (!this.at('newline') && !this.at('eof')) {
      this.next();
    }
  }

  private parseDottedName(): string {
    let name = this.expectName();
    while (this.at('.')) {
      this.next();
      name += '.' + this.expectName();
    }
    return name;
  }

  private parseImportFrom(): Stmt {
    const line = this.expect('from').line;
    let level = 0;
    while (this.at('.') || this.at('...')) {
      level += this.next().value.length;
    }
    const module = this.at('import') ? '' : this.parseDottedName();
    this.expect('import');
    const names: Array<{name: string; asName?: string}> = [];
    const parens = this.at('(');
    if (parens) {
      this.next();
    }
    while (!this.at('newline') && !this.at('eof') && !this.at(')')) {
      if (this.at('*')) {
        this.next();
        names.push({name: '*'});
      } else {
        const name = this.expectName();
        const asName = this.at('as') ? (this.next(), this.expectName()) : undefined;
        names.push({name, asName});
      }
      if (this.at(',')) {
        this.next();
      } else {
        break;
      }
    }
    if (parens) {
      this.expect(')');
    }
    return {kind: 'importFrom', module, level, names, line};
  }

  private parseDef(): Stmt {
    const line = this.expect('def').line;
    const name = this.expectName();
    this.expect('(');
    const params: Param[] = [];
    while (!this.at(')')) {
      if (this.at('*') || this.at('**') || this.at('/')) {
        this.next();
        if (this.peek().type === 'name') {
          this.next();
          this.skipAnnotation();
        }
      } else {
        const paramName = this.expectName();
        this.skipAnnotation();
        const def = this.at('=') ? (this.next(), this.parseExpr()) : undefined;
        params.push({name: paramName, default: def});
      }
      if (this.at(',')) {
        this.next();
      } else {
        break;
      }
    }
    this.expect(')');
    if (this.at('->')) {
      this.next();
      this.parseExpr();
    }
    const body = this.parseBlock();
    return {kind: 'def', name, params, body, line};
  }

  private skipAnnotation(): void {
    if (this.at(':')) {
      this.next();
      this.parseExpr();
    }
  }

  private parseClass(): Stmt {
    const line = this.expect('class').line;
    const name = this.expectName();
    const bases: Expr[] = [];
    if (this.at('(')) {
      this.next();
      for (const arg of this.parseArgs()) {
        if (arg.kind === 'positional') {
          bases.push(arg.value);
        }
      }
    }
    const body = this.parseBlock();
    return {kind: 'class', name, bases, body, line};
  }

  private parseIf(): Stmt {
    const line = this.next().line;
    const test = this.parseExpr();
    const body = this.parseBlock();
    let orelse: Stmt[] = [];
    if (this.at('elif')) {
      orelse = [this.parseIf()];
    } else if (this.at('else')) {
      this.next();
      orelse = this.parseBlock();
    }
    return {kind: 'if', test, body, orelse, line};
  }

  /** An expression, or a bare tuple such as `a, b`. */
  private parseExprList(): Expr {
    const first = this.parseStarOrExpr();
    if (!this.at(',')) {
      if (first.star) {
        throw new ParseError('Unexpected starred expression');
      }
      return first.value;
    }
    const items: ListItem[] = [first];
    while (this.at(',')) {
      this.next();
      if (this.at('newline') || this.at('eof') || this.at('=') || this.at(')')) {
        break;
      }
      items.push(this.parseStarOrExpr());
    }
    return {kind: 'tuple', items, line: first.value.line};
  }

  private parseStarOrExpr(): ListItem {
    if (this.at('*')) {
      this.next();
      return {star: true, value: this.parseExpr()};
    }
    return {star: false, value: this.parseExpr()};
  }

  private parseExpr(): Expr {
    const line = this.peek().line;
    if (this.at('lambda')) {
      while (!this.at(':')) {
        this.next();
      }
      this.next();
      this.parseExpr();
      return {kind: 'unknown', line};
    }
    const value = this.parseOr();
    if (this.at('if')) {
      // Conditional expression: the result depends on runtime values.
      this.next();
      this.parseOr();
      this.expect('else');
      this.parseExpr();
      return {kind: 'unknown', line};
    }
    return value;
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.at('or')) {
      const line = this.next().line;
      left = {kind: 'boolop', op: 'or', left, right: this.parseAnd(), line};
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.at('and')) {
      const line = this.next().line;
      left = {kind: 'boolop', op: 'and', left, right: this.parseNot(), line};
    }
    return left;
  }

  private parseNot(): Expr {
    if (this.at('not')) {
      const line = this.next().line;
      return {kind: 'not', value: this.parseNot(), line};
    }
    return this.parseComparison();
  }

  private parseComparison(): Expr {
    const left = this.parseBitOr();
    let compared = false;
    while (COMPARE_OPS.has(this.peek().value) && this.peek().type !== 'string') {
      this.next();
      if (this.at('not') || this.at('in')) {
        this.next();
      }
      this.parseBitOr();
      compared = true;
    }
    return compared ? {kind: 'compare', line: left.line} : left;
  }

  private parseBitOr(): Expr {
    let left = this.parseArith();
    while ((this.at('|') || this.at('&') || this.at('^')) && this.peek().type === 'op') {
      const op = this.next();
      left = {kind: 'binop', op: op.value, left, right: this.parseArith(), line: op.line};
    }
    return left;
  }

  private parseArith(): Expr {
    let left = this.parseTerm();
    while ((this.at('+') || this.at('-')) && this.peek().type === 'op') {
      const op = this.next();
      left = {kind: 'binop', op: op.value, left, right: this.parseTerm(), line: op.line};
    }
    return left;
  }

  private parseTerm(): Expr {
    let left = this.parseUnary();
    while (['*', '/', '//', '%', '@'].includes(this.peek().value) && this.peek().type === 'op') {
      const op = this.next();
      left = {kind: 'binop', op: op.value, left, right: this.parseUnary(), line: op.line};
    }
    return left;
  }

  private parseUnary(): Expr {
    if ((this.at('-') || this.at('+') || this.at('~')) && this.peek().type === 'op') {
      const line = this.next().line;
      this.parseUnary();
      return {kind: 'unknown', line};
    }
    if (this.at('await')) {
      this.next();
    }
    return this.parsePower();
  }

  private parsePower(): Expr {
    let value = this.parseAtom();
    for (;;) {
      if (this.at('.')) {
        this.next();
        value = {kind: 'attr', value, attr: this.expectName(), line: value.line};
      } else if (this.at('(')) {
        const line = this.next().line;
        value = {kind: 'call', func: value, args: this.parseArgs(), line};
      } else if (this.at('[')) {
        this.next();
        this.skipUntilClose(']');
        value = {kind: 'subscript', value, line: value.line};
      } else {
        break;
      }
    }
    if (this.at('**')) {
      this.next();
      this.parseUnary();
      return {kind: 'unknown', line: value.line};
    }
    return value;
  }

  /** Parses call arguments; the opening `(` is already consumed. */
  private parseArgs(): Arg[] {
    const args: Arg[] = [];
    while (!this.at(')')) {
      if (this.at('*')) {
        this.next();
        args.push({kind: 'star', value: this.parseExpr()});
      } else if (this.at('**')) {
        this.next();
        args.push({kind: 'doublestar', value: this.parseExpr()});
      } else if (this.peek().type === 'name' && this.at('=', 1)) {
        const name = this.next().value;
        this.next();
        args.push({kind: 'keyword', name, value: this.parseExpr()});
      } else {
        const value = this.parseExpr();
        if (this.at('for')) {
          // Generator argument.
          this.skipUntilClose(')');
          return [{kind: 'positional', value: {kind: 'unknown', line: value.line}}];
        }
        args.push({kind: 'positional', value});
      }
      if (this.at(',')) {
        this.next();
      } else {
        break;
      }
    }
    this.expect(')');
    return args;
  }

  /** Skips to the matching closer; the opener is already consumed. */
  private skipUntilClose(closer: string): void {
    let depth = 1;
    while (!this.at('eof')) {
      const tok = this.next();
      if (tok.type !== 'op') {
        continue;
      }
      if (tok.value === '(' || tok.value === '[' || tok.value === '{') {
        depth++;
      } else if (tok.value === ')' || tok.value === ']' || tok.value === '}') {
        depth--;
        if (depth === 0) {
          if (tok.value !== closer) {
            throw new ParseError(`Mismatched ${tok.value} at line ${tok.line + 1}`);
          }
          return;
        }
      }
    }
    throw new ParseError('Unexpected end of file');
  }

  private parseAtom(): Expr {
    const tok = this.peek();
    const line = tok.line;
    if (tok.type === 'string') {
      const parts: Token[] = [];
      while (this.peek().type === 'string') {
        parts.push(this.next());
      }
      const isFormat = parts.some(isFormatString);
      const value = parts
        .map(part => (isFormat && !isFormatString(part) ? escapeBraces(part.value) : part.value))
        .join('');
      return {kind: 'str', value, isFormat, line};
    }
    if (tok.type === 'number') {
      this.next();
      return {kind: 'num', value: tok.value, line};
    }
    if (tok.type === 'name') {
      if (EXPR_END.has(tok.value) || tok.value === 'in' || tok.value === 'and' || tok.value === 'or') {
        throw new ParseError(`Unexpected ${tok.value} at line ${line + 1}`);
      }
      this.next();
      if (tok.value === 'True' || tok.value === 'False') {
        return {kind: 'const', value: tok.value === 'True', line};
      }
      if (tok.value === 'None') {
        return {kind: 'const', value: null, line};
      }
      return {kind: 'name', id: tok.value, line};
    }
    if (tok.type === 'op') {
      if (tok.value === '(') {
        this.next();
        if (this.at(')')) {
          this.next();
          return {kind: 'tuple', items: [], line};
        }
        const first = this.parseStarOrExpr();
        if (this.at('for')) {
          this.skipUntilClose(')');
          return {kind: 'unknown', line};
        }
        if (this.at(')') && !first.star) {
          this.next();
          return first.value;
        }
        const items = [first, ...this.parseItemsUntil(')')];
        return {kind: 'tuple', items, line};
      }
      if (tok.value === '[') {
        this.next();
        if (this.at(']')) {
          this.next();
          return {kind: 'list', items: [], line};
        }
        const first = this.parseStarOrExpr();
        if (this.at('for')) {
          this.skipUntilClose(']');
          return {kind: 'unknown', line};
        }
        return {kind: 'list', items: [first, ...this.parseItemsUntil(']')], line};
      }
      if (tok.value === '{') {
        this.next();
        return this.parseDictOrSet(line);
      }
      if (tok.value === '...') {
        this.next();
        return {kind: 'unknown', line};
      }
    }
    throw new ParseError(`Unexpected ${tok.type} ${tok.value} at line ${line + 1}`);
  }

  /** Continues a list or tuple after its first item. */
  private parseItemsUntil(closer: string): ListItem[] {
    const items: ListItem[] = [];
    while (this.at(',')) {
      this.next();
      if (this.at(closer)) {
        break;
      }
      items.push(this.parseStarOrExpr());
    }
    this.expect(closer);
    return items;
  }

  private parseDictOrSet(line: number): Expr {
    const entries: Array<{key: Expr; value: Expr}> = [];
    while (!this.at('}')) {
      if (this.at('**')) {
        this.next();
        this.parseExpr();
      } else {
        const key = this.parseExpr();
        if (this.at('for')) {
          this.skipUntilClose('}');
          return {kind: 'unknown', line};
        }
        if (!this.at(':')) {
          // A set literal.
          this.skipUntilClose('}');
          return {kind: 'unknown', line};
        }
        this.next();
        const value = this.parseExpr();
        if (this.at('for')) {
          this.skipUntilClose('}');
          return {kind: 'unknown', line};
        }
        entries.push({key, value});
      }
      if (this.at(',')) {
        this.next();
      } else {
        break;
      }
    }
    this.expect('}');
    return {kind: 'dict', entries, line};
  }
}

/**
 * Format-string values keep `{{`/`}}` escaped until evaluation, so a plain
 * string joined onto an f-string must be escaped the same way.
 */
function escapeBraces(value: string): string {
  return value.replace(/[{}]/g, m => m + m);
}

function isFormatString(tok: Token): boolean {
  return tok.prefix?.includes('f') ?? false;
}
