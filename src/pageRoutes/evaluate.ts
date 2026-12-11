import * as ts from 'typescript';
import type {Location} from '../routes/evaluateUrls';
import type {JsModuleLoader} from './jsModules';

export class JsObject {
  constructor(
    public props = new Map<string, Value>(),
    /** Where the object literal is written, for click-through. */
    public loc?: Location,
  ) {}
}

type FunctionNode = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration | ts.ClassDeclaration;

export class JsFunction {
  constructor(
    public node: FunctionNode,
    public scope: Scope,
    public module: ModuleScope,
    public name: string | undefined,
    public loc: Location,
  ) {}
}

export class NativeFunction {
  constructor(
    public name: string,
    public impl: (args: Value[], thisValue: Value) => Promise<Value>,
  ) {}
}

/**
 * An imported binding that has not been read yet. Most imports in a route
 * file are components that only need a name and a file to open, so their
 * modules are parsed only when a value is actually needed.
 */
export class ImportRef {
  constructor(
    public localName: string,
    public specifier: string,
    /** The exported name, `default`, or `*` for a namespace import. */
    public imported: string,
    /** The file that has the import. */
    public fromPath: string,
  ) {}

  get displayName(): string {
    return this.imported === 'default' || this.imported === '*' ? this.localName : this.imported;
  }
}

/** `make(() => import('sentry/views/x'))` and the like: a component loaded on demand. */
export class LazyComponent {
  constructor(
    public specifier: string,
    public fromPath: string,
    public loc: Location,
  ) {}
}

export class Unknown {
  constructor(
    public reason: string,
    public loc?: Location,
  ) {}
}

export type Value =
  | undefined
  | null
  | string
  | number
  | boolean
  | Value[]
  | JsObject
  | JsFunction
  | NativeFunction
  | ImportRef
  | LazyComponent
  | Unknown;

/** A function to use in place of an imported one, keyed by its exported name. */
export type Natives = Record<string, (args: Value[], evaluator: JsEvaluator) => Promise<Value>>;

interface Binding {
  get(): Promise<Value>;
}

export class Scope {
  private vars = new Map<string, Binding>();

  constructor(public parent?: Scope) {}

  set(name: string, value: Value): void {
    this.vars.set(name, {get: async () => value});
  }

  setLazy(name: string, compute: () => Promise<Value>): void {
    let cached: Promise<Value> | undefined;
    this.vars.set(name, {get: () => (cached ??= compute())});
  }

  lookup(name: string): Binding | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name);
  }
}

export interface ModuleScope {
  path: string;
  source: ts.SourceFile;
  scope: Scope;
  exports: Map<string, () => Promise<Value>>;
  starExports: string[];
}

const RETURN = Symbol('return');
type Completion = {[RETURN]: true; value: Value} | undefined;

const MAX_CALL_DEPTH = 64;

/**
 * Evaluates the subset of TypeScript that route files are written in: object
 * and array literals, template strings, imports and re-exports, enums, and
 * plain functions with `const`, `if` and `return`. Anything else becomes an
 * `Unknown`, so one unsupported expression only blurs the value that used it.
 */
export class JsEvaluator {
  private modules = new Map<string, Promise<ModuleScope | undefined>>();
  private resolvingExports = new Set<string>();
  private depth = 0;
  private globals = new Scope();

  constructor(
    private loader: JsModuleLoader,
    private natives: Natives = {},
  ) {
    this.globals.set('Object', objectGlobal());
    this.globals.set('Boolean', new NativeFunction('Boolean', async ([v]) => truthy(v) === true));
    this.globals.set('String', new NativeFunction('String', async ([v]) => stringify(v)));
    this.globals.set('undefined', undefined);
  }

  moduleScope(path: string): Promise<ModuleScope | undefined> {
    let found = this.modules.get(path);
    if (!found) {
      found = this.buildModuleScope(path);
      this.modules.set(path, found);
    }
    return found;
  }

  /** A top-level binding of a file, exported or not. */
  async binding(path: string, name: string): Promise<Value> {
    const module = await this.moduleScope(path);
    const binding = module?.scope.lookup(name);
    return binding ? binding.get() : new Unknown(`${name} not found in ${path}`);
  }

  async exportOf(path: string, name: string): Promise<Value> {
    const key = `${path}#${name}`;
    if (this.resolvingExports.has(key)) {
      return new Unknown(`circular export ${key}`);
    }
    const module = await this.moduleScope(path);
    if (!module) {
      return new Unknown(`cannot read ${path}`);
    }
    if (name === '*') {
      return this.namespaceOf(module);
    }
    const direct = module.exports.get(name);
    if (direct) {
      return direct();
    }
    this.resolvingExports.add(key);
    try {
      for (const specifier of module.starExports) {
        const target = await this.loader.resolve(specifier, path);
        if (target) {
          const value = await this.exportOf(target, name);
          if (!(value instanceof Unknown)) {
            return value;
          }
        }
      }
    } finally {
      this.resolvingExports.delete(key);
    }
    return new Unknown(`${name} is not exported from ${path}`);
  }

  private async namespaceOf(module: ModuleScope): Promise<JsObject> {
    const object = new JsObject();
    for (const [name, get] of module.exports) {
      object.props.set(name, await get());
    }
    return object;
  }

  /** Reads an import's value. Other values are returned as they are. */
  async force(value: Value): Promise<Value> {
    if (!(value instanceof ImportRef)) {
      return value;
    }
    const target = await this.loader.resolve(value.specifier, value.fromPath);
    if (!target) {
      return new Unknown(`${value.specifier} is outside the workspace`);
    }
    return this.force(await this.exportOf(target, value.imported));
  }

  private async buildModuleScope(path: string): Promise<ModuleScope | undefined> {
    const loaded = await this.loader.load(path);
    if (!loaded) {
      return undefined;
    }
    const {source} = loaded;
    const module: ModuleScope = {path, source, scope: new Scope(this.globals), exports: new Map(), starExports: []};
    const {scope, exports} = module;
    const exportLocal = (exported: string, local: string) =>
      exports.set(exported, () => scope.lookup(local)?.get() ?? Promise.resolve(new Unknown(`${local} not found in ${path}`)));

    for (const stmt of source.statements) {
      const exported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
      const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);
      if (ts.isImportDeclaration(stmt)) {
        const clause = stmt.importClause;
        if (!clause || clause.isTypeOnly || !ts.isStringLiteral(stmt.moduleSpecifier)) {
          continue;
        }
        const specifier = stmt.moduleSpecifier.text;
        if (clause.name) {
          scope.set(clause.name.text, new ImportRef(clause.name.text, specifier, 'default', path));
        }
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) {
          scope.set(bindings.name.text, new ImportRef(bindings.name.text, specifier, '*', path));
        } else if (bindings) {
          for (const element of bindings.elements) {
            if (!element.isTypeOnly) {
              const imported = (element.propertyName ?? element.name).text;
              scope.set(element.name.text, new ImportRef(element.name.text, specifier, imported, path));
            }
          }
        }
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer) {
            const {initializer} = decl;
            const name = decl.name.text;
            scope.setLazy(name, () => this.evaluate(initializer, scope, module, name));
            if (exported) {
              exportLocal(name, name);
            }
          }
        }
      } else if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
        const name = stmt.name?.text;
        const fn = new JsFunction(stmt, scope, module, name, locationOf(stmt, path));
        if (name) {
          scope.set(name, fn);
        }
        if (exported) {
          exports.set(isDefault ? 'default' : name!, async () => fn);
        }
      } else if (ts.isEnumDeclaration(stmt)) {
        const name = stmt.name.text;
        scope.setLazy(name, () => this.evaluateEnum(stmt, scope, module));
        if (exported) {
          exportLocal(name, name);
        }
      } else if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly) {
          continue;
        }
        const from = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : undefined;
        if (!stmt.exportClause) {
          if (from) {
            module.starExports.push(from);
          }
        } else if (ts.isNamedExports(stmt.exportClause)) {
          for (const element of stmt.exportClause.elements) {
            const local = (element.propertyName ?? element.name).text;
            const name = element.name.text;
            if (from) {
              exports.set(name, () => this.force(new ImportRef(name, from, local, path)));
            } else {
              exportLocal(name, local);
            }
          }
        }
      } else if (ts.isExportAssignment(stmt)) {
        const {expression} = stmt;
        let cached: Promise<Value> | undefined;
        exports.set('default', () => (cached ??= this.evaluate(expression, scope, module)));
      }
    }
    return module;
  }

  private async evaluateEnum(decl: ts.EnumDeclaration, scope: Scope, module: ModuleScope): Promise<JsObject> {
    const object = new JsObject(new Map(), locationOf(decl, module.path));
    const enumScope = new Scope(scope);
    let next = 0;
    for (const member of decl.members) {
      const name = propertyNameText(member.name);
      if (name === undefined) {
        continue;
      }
      let value: Value = next;
      if (member.initializer) {
        value = await this.evaluate(member.initializer, enumScope, module);
      }
      if (typeof value === 'number') {
        next = value + 1;
        // Numeric enums map values back to names too.
        object.props.set(String(value), name);
      }
      object.props.set(name, value);
      enumScope.set(name, value);
    }
    return object;
  }

  async evaluate(node: ts.Expression, scope: Scope, module: ModuleScope, nameHint?: string): Promise<Value> {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) {
      return this.evaluate(node.expression, scope, module, nameHint);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return node.text;
    }
    if (ts.isNumericLiteral(node)) {
      return Number(node.text);
    }
    switch (node.kind) {
      case ts.SyntaxKind.TrueKeyword:
        return true;
      case ts.SyntaxKind.FalseKeyword:
        return false;
      case ts.SyntaxKind.NullKeyword:
        return null;
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const value = await this.force(await this.evaluate(span.expression, scope, module));
        text += isPrimitive(value) ? String(value) : `{${span.expression.getText()}}`;
        text += span.literal.text;
      }
      return text;
    }
    if (ts.isIdentifier(node)) {
      const binding = scope.lookup(node.text);
      return binding ? binding.get() : new Unknown(`${node.text} is not defined`, locationOf(node, module.path));
    }
    if (ts.isPropertyAccessExpression(node)) {
      const object = await this.force(await this.evaluate(node.expression, scope, module));
      if ((object === undefined || object === null) && node.questionDotToken) {
        return undefined;
      }
      return this.getProperty(object, node.name.text);
    }
    if (ts.isElementAccessExpression(node)) {
      const object = await this.force(await this.evaluate(node.expression, scope, module));
      if ((object === undefined || object === null) && node.questionDotToken) {
        return undefined;
      }
      const key = await this.force(await this.evaluate(node.argumentExpression, scope, module));
      return isPrimitive(key) ? this.getProperty(object, String(key)) : new Unknown(`unknown key ${node.argumentExpression.getText()}`);
    }
    if (ts.isObjectLiteralExpression(node)) {
      return this.evaluateObject(node, scope, module);
    }
    if (ts.isArrayLiteralExpression(node)) {
      const items: Value[] = [];
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) {
          const spread = await this.force(await this.evaluate(element.expression, scope, module));
          if (Array.isArray(spread)) {
            items.push(...spread);
          } else {
            items.push(new Unknown(`cannot spread ${element.expression.getText()}`, locationOf(element, module.path)));
          }
        } else if (ts.isOmittedExpression(element)) {
          items.push(undefined);
        } else {
          items.push(await this.evaluate(element, scope, module));
        }
      }
      return items;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      return new JsFunction(node, scope, module, node.name?.text ?? nameHint, locationOf(node, module.path));
    }
    if (ts.isCallExpression(node)) {
      return this.evaluateCall(node, scope, module);
    }
    if (ts.isConditionalExpression(node)) {
      const test = truthy(await this.force(await this.evaluate(node.condition, scope, module)));
      if (test === undefined) {
        return new Unknown(`unknown condition ${node.condition.getText()}`, locationOf(node, module.path));
      }
      return this.evaluate(test ? node.whenTrue : node.whenFalse, scope, module, nameHint);
    }
    if (ts.isBinaryExpression(node)) {
      return this.evaluateBinary(node, scope, module);
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const operand = await this.force(await this.evaluate(node.operand, scope, module));
      if (node.operator === ts.SyntaxKind.ExclamationToken) {
        const test = truthy(operand);
        return test === undefined ? new Unknown('unknown negation') : !test;
      }
      if (node.operator === ts.SyntaxKind.MinusToken && typeof operand === 'number') {
        return -operand;
      }
    }
    return new Unknown(`unsupported ${ts.SyntaxKind[node.kind]}`, locationOf(node, module.path));
  }

  private async evaluateObject(node: ts.ObjectLiteralExpression, scope: Scope, module: ModuleScope): Promise<JsObject> {
    const object = new JsObject(new Map(), locationOf(node, module.path));
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key = ts.isComputedPropertyName(prop.name)
          ? await this.force(await this.evaluate(prop.name.expression, scope, module))
          : propertyNameText(prop.name);
        if (isPrimitive(key)) {
          object.props.set(String(key), await this.evaluate(prop.initializer, scope, module, String(key)));
        }
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        const binding = scope.lookup(prop.name.text);
        object.props.set(prop.name.text, binding ? await binding.get() : new Unknown(`${prop.name.text} is not defined`));
      } else if (ts.isSpreadAssignment(prop)) {
        const spread = await this.force(await this.evaluate(prop.expression, scope, module));
        if (spread instanceof JsObject) {
          for (const [key, value] of spread.props) {
            object.props.set(key, value);
          }
        }
      } else if (ts.isMethodDeclaration(prop)) {
        const key = propertyNameText(prop.name);
        if (key !== undefined) {
          object.props.set(key, new JsFunction(prop, scope, module, key, locationOf(prop, module.path)));
        }
      }
    }
    return object;
  }

  private async evaluateBinary(node: ts.BinaryExpression, scope: Scope, module: ModuleScope): Promise<Value> {
    const op = node.operatorToken.kind;
    const left = await this.force(await this.evaluate(node.left, scope, module));
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const test = truthy(left);
      if (test === undefined) {
        return new Unknown(`unknown ${node.getText()}`);
      }
      const useLeft = op === ts.SyntaxKind.AmpersandAmpersandToken ? !test : test;
      return useLeft ? left : this.evaluate(node.right, scope, module);
    }
    if (op === ts.SyntaxKind.QuestionQuestionToken) {
      return left === undefined || left === null ? this.evaluate(node.right, scope, module) : left;
    }
    const right = await this.force(await this.evaluate(node.right, scope, module));
    if (!isPrimitive(left) || !isPrimitive(right)) {
      if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        // Objects and arrays are never equal to null, which is what route filters compare against.
        if ((left === null || right === null) && !(left instanceof Unknown) && !(right instanceof Unknown)) {
          return op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
        }
      }
      return new Unknown(`unsupported operands for ${node.operatorToken.getText()}`);
    }
    switch (op) {
      case ts.SyntaxKind.PlusToken:
        return typeof left === 'number' && typeof right === 'number' ? left + right : String(left) + String(right);
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
        return left === right;
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return left !== right;
      case ts.SyntaxKind.EqualsEqualsToken:
        return left == right; // eslint-disable-line eqeqeq
      case ts.SyntaxKind.ExclamationEqualsToken:
        return left != right; // eslint-disable-line eqeqeq
    }
    return new Unknown(`unsupported operator ${node.operatorToken.getText()}`);
  }

  private async evaluateCall(node: ts.CallExpression, scope: Scope, module: ModuleScope): Promise<Value> {
    const lazy = lazyImport(node);
    if (lazy) {
      return new LazyComponent(lazy.text, module.path, locationOf(lazy, module.path));
    }
    let thisValue: Value;
    let callee: Value;
    if (ts.isPropertyAccessExpression(node.expression)) {
      thisValue = await this.force(await this.evaluate(node.expression.expression, scope, module));
      callee = (thisValue === undefined || thisValue === null) && node.expression.questionDotToken ? undefined : this.getProperty(thisValue, node.expression.name.text);
    } else {
      callee = await this.evaluate(node.expression, scope, module);
    }
    if ((callee === undefined || callee === null) && node.questionDotToken) {
      return undefined;
    }
    const args: Value[] = [];
    for (const arg of node.arguments) {
      if (ts.isSpreadElement(arg)) {
        const spread = await this.force(await this.evaluate(arg.expression, scope, module));
        args.push(...(Array.isArray(spread) ? spread : []));
      } else {
        args.push(await this.evaluate(arg, scope, module));
      }
    }
    if (callee instanceof ImportRef) {
      const native = this.natives[callee.imported];
      if (native) {
        return native(await Promise.all(args.map(arg => this.force(arg))), this);
      }
      // Higher-order components like `errorHandler(X)` only wrap the route's component.
      const [first] = args;
      if (first instanceof JsFunction && (ts.isArrowFunction(first.node) || ts.isFunctionExpression(first.node))) {
        // Given a callback, as in `redirectDeprecatedProjectRoute(params => url)`,
        // the imported factory is what names the component.
        return callee;
      }
      if (isComponentLike(first)) {
        return first;
      }
    }
    return this.call(await this.force(callee), args, thisValue, locationOf(node, module.path));
  }

  async call(callee: Value, args: Value[], thisValue?: Value, loc?: Location): Promise<Value> {
    if (callee instanceof NativeFunction) {
      return callee.impl(await Promise.all(args.map(arg => this.force(arg))), thisValue);
    }
    if (!(callee instanceof JsFunction) || ts.isClassDeclaration(callee.node)) {
      return new Unknown(`call of ${describe(callee)}, which is not a function`, loc);
    }
    if (this.depth >= MAX_CALL_DEPTH) {
      return new Unknown('call stack too deep', loc);
    }
    const {node, module} = callee;
    const scope = new Scope(callee.scope);
    for (const [i, param] of node.parameters.entries()) {
      let value = param.dotDotDotToken ? args.slice(i) : args[i];
      if (value === undefined && param.initializer) {
        value = await this.evaluate(param.initializer, scope, module);
      }
      await this.bind(param.name, value, scope);
    }
    this.depth++;
    try {
      if (!node.body) {
        return undefined;
      }
      if (!ts.isBlock(node.body)) {
        return await this.evaluate(node.body, scope, module);
      }
      const done = await this.execute(node.body.statements, scope, module);
      return done?.value;
    } finally {
      this.depth--;
    }
  }

  private async bind(name: ts.BindingName, value: Value, scope: Scope): Promise<void> {
    if (ts.isIdentifier(name)) {
      scope.set(name.text, value);
      return;
    }
    const forced = await this.force(value);
    for (const [i, element] of name.elements.entries()) {
      if (ts.isOmittedExpression(element)) {
        continue;
      }
      let part: Value;
      if (ts.isObjectBindingPattern(name)) {
        const key = element.propertyName ? propertyNameText(element.propertyName) : ts.isIdentifier(element.name) ? element.name.text : undefined;
        part = key === undefined ? undefined : this.getProperty(forced, key);
      } else {
        part = Array.isArray(forced) ? forced[i] : undefined;
      }
      await this.bind(element.name, part, scope);
    }
  }

  private async execute(statements: readonly ts.Statement[], scope: Scope, module: ModuleScope): Promise<Completion> {
    // Function declarations are hoisted, so a body can call one defined below.
    for (const stmt of statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        scope.set(stmt.name.text, new JsFunction(stmt, scope, module, stmt.name.text, locationOf(stmt, module.path)));
      }
    }
    for (const stmt of statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          const nameHint = ts.isIdentifier(decl.name) ? decl.name.text : undefined;
          const value = decl.initializer ? await this.evaluate(decl.initializer, scope, module, nameHint) : undefined;
          await this.bind(decl.name, value, scope);
        }
      } else if (ts.isReturnStatement(stmt)) {
        return {[RETURN]: true, value: stmt.expression ? await this.evaluate(stmt.expression, scope, module) : undefined};
      } else if (ts.isIfStatement(stmt)) {
        const test = truthy(await this.force(await this.evaluate(stmt.expression, scope, module)));
        const branch = test ? stmt.thenStatement : stmt.elseStatement;
        if (test !== undefined && branch) {
          const done = await this.execute(ts.isBlock(branch) ? branch.statements : [branch], new Scope(scope), module);
          if (done) {
            return done;
          }
        }
      } else if (ts.isBlock(stmt)) {
        const done = await this.execute(stmt.statements, new Scope(scope), module);
        if (done) {
          return done;
        }
      } else if (ts.isExpressionStatement(stmt)) {
        await this.evaluate(stmt.expression, scope, module);
      }
    }
    return undefined;
  }

  getProperty(object: Value, name: string): Value {
    if (object instanceof JsObject) {
      return object.props.get(name);
    }
    if (Array.isArray(object)) {
      if (name === 'length') {
        return object.length;
      }
      if (/^\d+$/.test(name)) {
        return object[Number(name)];
      }
      return arrayMethod(this, object, name);
    }
    if (typeof object === 'string') {
      if (name === 'length') {
        return object.length;
      }
      return stringMethod(object, name);
    }
    if (object instanceof Unknown) {
      return object;
    }
    return new Unknown(`.${name} of ${describe(object)}`);
  }
}

function arrayMethod(evaluator: JsEvaluator, array: Value[], name: string): Value {
  const callback = (fn: Value) => (value: Value, index: number) => evaluator.call(fn, [value, index, array]);
  const native = (impl: (args: Value[]) => Promise<Value>) => new NativeFunction(`Array.${name}`, impl);
  switch (name) {
    case 'map':
      return native(async ([fn]) => {
        const out: Value[] = [];
        for (const [i, item] of array.entries()) {
          out.push(await callback(fn)(item, i));
        }
        return out;
      });
    case 'flatMap':
      return native(async ([fn]) => {
        const out: Value[] = [];
        for (const [i, item] of array.entries()) {
          const result = await evaluator.force(await callback(fn)(item, i));
          out.push(...(Array.isArray(result) ? result : [result]));
        }
        return out;
      });
    case 'filter':
      return native(async ([fn]) => {
        const out: Value[] = [];
        for (const [i, item] of array.entries()) {
          if (truthy(await evaluator.force(await callback(fn)(item, i)))) {
            out.push(item);
          }
        }
        return out;
      });
    case 'find':
      return native(async ([fn]) => {
        for (const [i, item] of array.entries()) {
          if (truthy(await evaluator.force(await callback(fn)(item, i)))) {
            return item;
          }
        }
        return undefined;
      });
    case 'some':
      return native(async ([fn]) => {
        for (const [i, item] of array.entries()) {
          if (truthy(await evaluator.force(await callback(fn)(item, i)))) {
            return true;
          }
        }
        return false;
      });
    case 'includes':
      return native(async ([needle]) => array.includes(needle));
    case 'concat':
      return native(async args => array.concat(...args.map(arg => (Array.isArray(arg) ? arg : [arg]))));
    case 'flat':
      return native(async () => array.flatMap(item => (Array.isArray(item) ? item : [item])));
    case 'join':
      return native(async ([sep]) => array.map(stringify).join(typeof sep === 'string' ? sep : ','));
    case 'slice':
      return native(async ([start, end]) => array.slice(typeof start === 'number' ? start : 0, typeof end === 'number' ? end : undefined));
    case 'push':
      return native(async args => array.push(...args));
  }
  return new Unknown(`Array.${name}`);
}

function stringMethod(text: string, name: string): Value {
  const native = (impl: (args: Value[]) => Promise<Value>) => new NativeFunction(`String.${name}`, impl);
  switch (name) {
    case 'startsWith':
      return native(async ([s]) => text.startsWith(stringify(s)));
    case 'endsWith':
      return native(async ([s]) => text.endsWith(stringify(s)));
    case 'includes':
      return native(async ([s]) => text.includes(stringify(s)));
    case 'slice':
      return native(async ([start, end]) => text.slice(typeof start === 'number' ? start : 0, typeof end === 'number' ? end : undefined));
    case 'toLowerCase':
      return native(async () => text.toLowerCase());
    case 'replace':
      return native(async ([from, to]) => (typeof from === 'string' && typeof to === 'string' ? text.replace(from, to) : new Unknown('String.replace')));
  }
  return new Unknown(`String.${name}`);
}

function objectGlobal(): JsObject {
  const object = new JsObject();
  const entriesOf = (value: Value): Array<[string, Value]> => (value instanceof JsObject ? [...value.props] : []);
  // An object that did not evaluate must not read as empty, or its routes would vanish without a problem.
  const over = (name: string, map: (entry: [string, Value]) => Value) =>
    new NativeFunction(`Object.${name}`, async ([o]) => (o instanceof JsObject ? entriesOf(o).map(map) : new Unknown(`Object.${name} of ${describe(o)}`)));
  object.props.set('values', over('values', ([, v]) => v));
  object.props.set('keys', over('keys', ([k]) => k));
  object.props.set('entries', over('entries', entry => [...entry]));
  object.props.set(
    'fromEntries',
    new NativeFunction('Object.fromEntries', async ([entries]) => {
      const out = new JsObject();
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (Array.isArray(entry) && isPrimitive(entry[0])) {
          out.props.set(String(entry[0]), entry[1]);
        }
      }
      return out;
    }),
  );
  object.props.set(
    'assign',
    new NativeFunction('Object.assign', async ([target, ...sources]) => {
      if (target instanceof JsObject) {
        for (const source of sources) {
          entriesOf(source).forEach(([k, v]) => target.props.set(k, v));
        }
      }
      return target;
    }),
  );
  return object;
}

/**
 * The `import('x')` in `fn(() => import('x'))`, which every lazy-loading
 * helper takes. Only a callback that returns the import counts, so a `.map`
 * callback that builds lazy routes is still evaluated.
 */
function lazyImport(node: ts.CallExpression): ts.StringLiteral | undefined {
  for (const arg of node.arguments) {
    if (!ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg)) {
      continue;
    }
    let body: ts.Node = arg.body;
    if (ts.isBlock(body)) {
      const [only] = body.statements;
      if (body.statements.length !== 1 || !ts.isReturnStatement(only) || !only.expression) {
        continue;
      }
      body = only.expression;
    }
    const found = importCallOf(body);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** `import('x')`, also with `.then(...)` chained on it. */
function importCallOf(node: ts.Node): ts.StringLiteral | undefined {
  if (ts.isParenthesizedExpression(node)) {
    return importCallOf(node.expression);
  }
  if (!ts.isCallExpression(node)) {
    return undefined;
  }
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const [specifier] = node.arguments;
    return specifier && ts.isStringLiteral(specifier) ? specifier : undefined;
  }
  return ts.isPropertyAccessExpression(node.expression) ? importCallOf(node.expression.expression) : undefined;
}

export function isComponentLike(value: Value): boolean {
  return value instanceof ImportRef || value instanceof LazyComponent || value instanceof JsFunction;
}

function isPrimitive(value: Value): value is string | number | boolean | null | undefined {
  return value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** JS truthiness, or undefined when the value is not known. */
export function truthy(value: Value): boolean | undefined {
  if (value instanceof Unknown || value instanceof ImportRef) {
    return undefined;
  }
  if (isPrimitive(value)) {
    return Boolean(value);
  }
  return true;
}

function stringify(value: Value): string {
  return isPrimitive(value) ? String(value) : `{${describe(value)}}`;
}

function describe(value: Value): string {
  if (value instanceof Unknown) {
    return `unknown: ${value.reason}`;
  }
  if (value instanceof ImportRef) {
    return value.displayName;
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  if (value instanceof JsObject) {
    return 'object';
  }
  return value === null ? 'null' : typeof value === 'object' ? value.constructor.name : typeof value;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(m => m.kind === kind) ?? false);
}

function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) {
    return name.text;
  }
  return undefined;
}

export function locationOf(node: ts.Node, path: string): Location {
  const source = node.getSourceFile();
  return {path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line};
}
