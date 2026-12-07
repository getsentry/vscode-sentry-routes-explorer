import type {Expr, Stmt} from '../python/ast';
import {resolveImportModule, type ModuleLoader, type ParsedModule} from './moduleLoader';

export interface Location {
  path: string;
  /** 0-based */
  line: number;
}

/** A class-based view referenced as `SomeEndpoint.as_view()`. */
export interface ViewRef {
  className: string;
  /** The module the class name was imported from. */
  module: string;
}

export interface RoutePiece {
  route: string;
  /** `path()` uses `<converter:name>` syntax, `re_path()` uses a regex. */
  syntax: 'path' | 'regex';
}

export interface RawRoute {
  pieces: RoutePiece[];
  view?: ViewRef;
  /** Why `view` is missing. */
  viewProblem?: string;
  name?: string;
  location: Location;
}

export interface UrlProblem {
  message: string;
  location: Location;
}

export interface UrlTree {
  routes: RawRoute[];
  /** Modules that define at least one `path()`/`re_path()` reached from the root. */
  urlModules: string[];
  problems: UrlProblem[];
}

type Value =
  | {t: 'str'; v: string}
  | {t: 'bool'; v: boolean}
  | {t: 'none'}
  | {t: 'list'; items: Value[]}
  | {t: 'pattern'; piece: RoutePiece; view: Value; name?: string; location: Location}
  | {t: 'include'; target: Value; location: Location}
  | {t: 'view'; ref: ViewRef}
  | {t: 'importRef'; module: string; name: string}
  | {t: 'module'; module: string}
  | {t: 'func'; def: Extract<Stmt, {kind: 'def'}>; scope: Scope}
  | {t: 'django'; name: string}
  | {t: 'unknown'; why: string};

const UNKNOWN = (why: string): Value => ({t: 'unknown', why});

const DJANGO_URL_FUNCTIONS = new Set(['path', 're_path', 'url', 'include']);

interface Scope {
  module: ParsedModule;
  vars: Map<string, Value>;
  parent?: Scope;
}

/**
 * Evaluates Django URL modules statically, starting from one module's
 * `urlpatterns`. It models the subset these modules use: imports, list
 * literals and spreads, `include()`, helper functions with `if`/`return`,
 * `+` on lists, and f-strings. Anything else becomes a recorded problem
 * rather than a guess.
 */
export class UrlEvaluator {
  private moduleScopes = new Map<string, Promise<Scope | undefined>>();
  /** Lets a circular import see the partly-evaluated module, as Python does. */
  private inProgress = new Map<string, Scope>();
  private urlModules = new Set<string>();
  private problems: UrlProblem[] = [];
  private routes: RawRoute[] = [];

  constructor(private loader: ModuleLoader) {}

  async evaluate(rootModule: string, variable = 'urlpatterns'): Promise<UrlTree> {
    const patterns = await this.moduleAttribute(rootModule, variable);
    const root = await this.loader.load(rootModule);
    const location = {path: root?.path ?? rootModule, line: 0};
    await this.flatten(patterns, [], location);
    return {routes: this.routes, urlModules: [...this.urlModules].sort(), problems: this.problems};
  }

  private async flatten(value: Value, prefix: RoutePiece[], location: Location): Promise<void> {
    if (value.t !== 'list') {
      this.problems.push({message: `Expected a list of URL patterns, found ${describe(value)}`, location});
      return;
    }
    for (const item of value.items) {
      if (item.t !== 'pattern') {
        this.problems.push({message: `Unrecognized URL entry: ${describe(item)}`, location});
        continue;
      }
      const pieces = [...prefix, item.piece];
      if (item.view.t === 'include') {
        const included = await this.resolveInclude(item.view.target);
        await this.flatten(included, pieces, item.location);
      } else if (item.view.t === 'view') {
        this.routes.push({pieces, view: item.view.ref, name: item.name, location: item.location});
      } else {
        this.routes.push({pieces, viewProblem: describe(item.view), name: item.name, location: item.location});
      }
    }
  }

  private async resolveInclude(target: Value): Promise<Value> {
    if (target.t === 'list') {
      return target;
    }
    if (target.t === 'str') {
      return this.moduleAttribute(target.v, 'urlpatterns');
    }
    if (target.t === 'module') {
      return this.moduleAttribute(target.module, 'urlpatterns');
    }
    return target;
  }

  private async moduleAttribute(moduleName: string, name: string): Promise<Value> {
    const scope = await this.moduleScope(moduleName);
    if (!scope) {
      return UNKNOWN(`module ${moduleName} not found`);
    }
    const value = scope.vars.get(name);
    if (!value) {
      return UNKNOWN(`${moduleName}.${name} not found`);
    }
    return this.force(value);
  }

  private moduleScope(moduleName: string): Promise<Scope | undefined> {
    const partial = this.inProgress.get(moduleName);
    if (partial) {
      return Promise.resolve(partial);
    }
    let scope = this.moduleScopes.get(moduleName);
    if (!scope) {
      scope = this.loader.load(moduleName).then(async module => {
        if (!module) {
          return undefined;
        }
        const moduleScopeValue: Scope = {module, vars: new Map()};
        this.inProgress.set(moduleName, moduleScopeValue);
        try {
          await this.execBlock(module.body, moduleScopeValue);
        } finally {
          this.inProgress.delete(moduleName);
        }
        return moduleScopeValue;
      });
      this.moduleScopes.set(moduleName, scope);
    }
    return scope;
  }

  /** Runs statements; returns the value of a `return`, if one ran. */
  private async execBlock(body: Stmt[], scope: Scope): Promise<Value | undefined> {
    for (const stmt of body) {
      switch (stmt.kind) {
        case 'import': {
          const top = stmt.module.split('.')[0];
          scope.vars.set(stmt.asName ?? top, {t: 'module', module: stmt.asName ? stmt.module : top});
          break;
        }
        case 'importFrom': {
          const module = resolveImportModule(scope.module, stmt.module, stmt.level);
          for (const {name, asName} of stmt.names) {
            if (name === '*') {
              continue;
            }
            const value: Value = module.startsWith('django.') && DJANGO_URL_FUNCTIONS.has(name)
              ? {t: 'django', name}
              : {t: 'importRef', module, name};
            scope.vars.set(asName ?? name, value);
          }
          break;
        }
        case 'assign': {
          const value = await this.eval(stmt.value, scope);
          if (stmt.augmented) {
            const current = scope.vars.get(stmt.target);
            scope.vars.set(stmt.target, current ? await this.add(current, value) : UNKNOWN(`+= on undefined ${stmt.target}`));
          } else {
            scope.vars.set(stmt.target, value);
          }
          break;
        }
        case 'def':
          scope.vars.set(stmt.name, {t: 'func', def: stmt, scope});
          break;
        case 'if': {
          const test = await this.eval(stmt.test, scope);
          const truthy = isTruthy(test);
          if (truthy === undefined) {
            this.problems.push({
              message: `Could not evaluate condition (${describe(test)}); assumed false`,
              location: {path: scope.module.path, line: stmt.line},
            });
          }
          const result = await this.execBlock(truthy ? stmt.body : stmt.orelse, scope);
          if (result) {
            return result;
          }
          break;
        }
        case 'return':
          return stmt.value ? this.eval(stmt.value, scope) : {t: 'none'};
        default:
          break;
      }
    }
    return undefined;
  }

  private lookup(name: string, scope: Scope): Value | undefined {
    for (let s: Scope | undefined = scope; s; s = s.parent) {
      const value = s.vars.get(name);
      if (value) {
        return value;
      }
    }
    return undefined;
  }

  /** Turns a lazy import into the value it names. */
  private async force(value: Value): Promise<Value> {
    if (value.t !== 'importRef') {
      return value;
    }
    const submodule = `${value.module}.${value.name}`;
    if (await this.loader.load(submodule)) {
      return {t: 'module', module: submodule};
    }
    return this.moduleAttribute(value.module, value.name);
  }

  private async eval(expr: Expr, scope: Scope): Promise<Value> {
    const location = {path: scope.module.path, line: expr.line};
    switch (expr.kind) {
      case 'str':
        return {t: 'str', v: expr.isFormat ? await this.format(expr.value, scope) : expr.value};
      case 'const':
        return expr.value === null ? {t: 'none'} : {t: 'bool', v: expr.value};
      case 'name': {
        const value = this.lookup(expr.id, scope);
        return value ? this.force(value) : UNKNOWN(`name ${expr.id}`);
      }
      case 'attr': {
        const base = await this.eval(expr.value, scope);
        if (base.t === 'module') {
          return this.force({t: 'importRef', module: base.module, name: expr.attr});
        }
        return UNKNOWN(`attribute ${expr.attr} of ${describe(base)}`);
      }
      case 'list':
      case 'tuple': {
        const items: Value[] = [];
        for (const item of expr.items) {
          const value = await this.eval(item.value, scope);
          if (item.star) {
            if (value.t === 'list') {
              items.push(...value.items);
            } else {
              items.push(UNKNOWN(`spread of ${describe(value)}`));
            }
          } else {
            items.push(value);
          }
        }
        return {t: 'list', items};
      }
      case 'binop':
        if (expr.op === '+') {
          return this.add(await this.eval(expr.left, scope), await this.eval(expr.right, scope));
        }
        return UNKNOWN(`operator ${expr.op}`);
      case 'boolop': {
        const left = await this.eval(expr.left, scope);
        const truthy = isTruthy(left);
        if (truthy === undefined) {
          return UNKNOWN('boolean expression');
        }
        return truthy === (expr.op === 'or') ? left : this.eval(expr.right, scope);
      }
      case 'not': {
        const truthy = isTruthy(await this.eval(expr.value, scope));
        return truthy === undefined ? UNKNOWN('not') : {t: 'bool', v: !truthy};
      }
      case 'call':
        return this.call(expr, scope, location);
      default:
        return UNKNOWN(expr.kind);
    }
  }

  private async add(left: Value, right: Value): Promise<Value> {
    if (left.t === 'list' && right.t === 'list') {
      return {t: 'list', items: [...left.items, ...right.items]};
    }
    if (left.t === 'str' && right.t === 'str') {
      return {t: 'str', v: left.v + right.v};
    }
    return UNKNOWN(`${describe(left)} + ${describe(right)}`);
  }

  private async call(expr: Extract<Expr, {kind: 'call'}>, scope: Scope, location: Location): Promise<Value> {
    // `Foo.as_view()` names the class without needing to load its module.
    if (expr.func.kind === 'attr' && expr.func.attr === 'as_view') {
      return this.viewRef(expr.func.value, scope);
    }

    const bound = expr.func.kind === 'name' ? this.lookup(expr.func.id, scope) : await this.eval(expr.func, scope);
    const func = bound && (await this.force(bound));
    if (!func) {
      return UNKNOWN(`call to ${expr.func.kind === 'name' ? expr.func.id : 'expression'}`);
    }

    const positional: Value[] = [];
    const keywords = new Map<string, Value>();
    for (const arg of expr.args) {
      const value = await this.eval(arg.value, scope);
      if (arg.kind === 'positional') {
        positional.push(value);
      } else if (arg.kind === 'keyword' && arg.name) {
        keywords.set(arg.name, value);
      } else if (arg.kind === 'star' && value.t === 'list') {
        positional.push(...value.items);
      }
    }

    if (func.t === 'django') {
      if (func.name === 'include') {
        const target = positional[0] ?? keywords.get('arg') ?? UNKNOWN('include()');
        // `include((patterns, app_name))` passes a tuple.
        const unwrapped = target.t === 'list' && target.items.length === 2 && target.items[1].t === 'str' && target.items[0].t === 'list'
          ? target.items[0]
          : target;
        return {t: 'include', target: unwrapped, location};
      }
      this.urlModules.add(scope.module.name);
      const route = positional[0] ?? keywords.get('route') ?? keywords.get('regex');
      const view = positional[1] ?? keywords.get('view') ?? UNKNOWN('missing view');
      const name = keywords.get('name') ?? positional[3];
      if (route?.t !== 'str') {
        return UNKNOWN(`route of ${func.name}()`);
      }
      return {
        t: 'pattern',
        piece: {route: route.v, syntax: func.name === 'path' ? 'path' : 'regex'},
        view,
        name: name?.t === 'str' ? name.v : undefined,
        location,
      };
    }

    if (func.t === 'func') {
      const local: Scope = {module: func.scope.module, vars: new Map(), parent: func.scope};
      func.def.params.forEach((param, index) => {
        const value = positional[index] ?? keywords.get(param.name);
        if (value) {
          local.vars.set(param.name, value);
        }
      });
      for (const param of func.def.params) {
        if (!local.vars.has(param.name) && param.default) {
          local.vars.set(param.name, await this.eval(param.default, local));
        }
      }
      return (await this.execBlock(func.def.body, local)) ?? {t: 'none'};
    }

    return UNKNOWN(`call to ${describe(func)}`);
  }

  private async viewRef(target: Expr, scope: Scope): Promise<Value> {
    if (target.kind === 'name') {
      const bound = this.lookup(target.id, scope);
      if (bound?.t === 'importRef') {
        return {t: 'view', ref: {className: bound.name, module: bound.module}};
      }
      if (!bound) {
        // Defined in this module, eg a class declared next to the patterns.
        return {t: 'view', ref: {className: target.id, module: scope.module.name}};
      }
      return UNKNOWN(`${target.id}.as_view()`);
    }
    if (target.kind === 'attr') {
      const base = await this.eval(target.value, scope);
      if (base.t === 'module') {
        return {t: 'view', ref: {className: target.attr, module: base.module}};
      }
    }
    return UNKNOWN('as_view() on an expression');
  }

  /** Fills `{name}` and `{a.b}` fields; fields it cannot evaluate stay as written. */
  private async format(template: string, scope: Scope): Promise<string> {
    const parts = template.split(/(\{\{|\}\}|\{[^{}]*\})/);
    let out = '';
    for (const part of parts) {
      if (part === '{{') {
        out += '{';
      } else if (part === '}}') {
        out += '}';
      } else if (part.startsWith('{') && part.endsWith('}')) {
        const field = part.slice(1, -1).split(/[!:]/)[0].trim();
        let value: Value | undefined;
        if (/^[A-Za-z_][\w.]*$/.test(field)) {
          const [head, ...rest] = field.split('.');
          value = this.lookup(head, scope);
          value = value ? await this.force(value) : undefined;
          for (const attr of rest) {
            value = value?.t === 'module' ? await this.force({t: 'importRef', module: value.module, name: attr}) : undefined;
          }
        }
        out += value?.t === 'str' ? value.v : part;
      } else {
        out += part;
      }
    }
    return out;
  }
}

function isTruthy(value: Value): boolean | undefined {
  switch (value.t) {
    case 'bool':
      return value.v;
    case 'none':
      return false;
    case 'str':
      return value.v.length > 0;
    case 'list':
      return value.items.length > 0;
    case 'unknown':
    case 'importRef':
      return undefined;
    default:
      return true;
  }
}

function describe(value: Value): string {
  switch (value.t) {
    case 'unknown':
      return `unknown (${value.why})`;
    case 'str':
      return JSON.stringify(value.v);
    case 'module':
      return `module ${value.module}`;
    case 'importRef':
      return `${value.module}.${value.name}`;
    default:
      return value.t;
  }
}
