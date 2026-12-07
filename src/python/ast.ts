export type Expr =
  | {kind: 'name'; id: string; line: number}
  | {kind: 'attr'; value: Expr; attr: string; line: number}
  | {kind: 'call'; func: Expr; args: Arg[]; line: number}
  | {kind: 'subscript'; value: Expr; line: number}
  | {kind: 'str'; value: string; isFormat: boolean; line: number}
  | {kind: 'num'; value: string; line: number}
  | {kind: 'const'; value: boolean | null; line: number}
  | {kind: 'list'; items: ListItem[]; line: number}
  | {kind: 'tuple'; items: ListItem[]; line: number}
  | {kind: 'dict'; entries: Array<{key: Expr; value: Expr}>; line: number}
  | {kind: 'binop'; op: string; left: Expr; right: Expr; line: number}
  | {kind: 'boolop'; op: 'and' | 'or'; left: Expr; right: Expr; line: number}
  | {kind: 'not'; value: Expr; line: number}
  | {kind: 'compare'; line: number}
  | {kind: 'unknown'; line: number};

export interface ListItem {
  star: boolean;
  value: Expr;
}

export interface Arg {
  kind: 'positional' | 'star' | 'keyword' | 'doublestar';
  name?: string;
  value: Expr;
}

export interface Param {
  name: string;
  default?: Expr;
}

export type Stmt =
  | {kind: 'import'; module: string; asName?: string; line: number}
  | {kind: 'importFrom'; module: string; level: number; names: Array<{name: string; asName?: string}>; line: number}
  | {kind: 'assign'; target: string; value: Expr; augmented: boolean; line: number}
  | {kind: 'def'; name: string; params: Param[]; body: Stmt[]; line: number}
  | {kind: 'class'; name: string; bases: Expr[]; body: Stmt[]; line: number}
  | {kind: 'if'; test: Expr; body: Stmt[]; orelse: Stmt[]; line: number}
  | {kind: 'return'; value?: Expr; line: number}
  | {kind: 'other'; line: number};
