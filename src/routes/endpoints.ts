import type {Expr, Stmt} from '../python/ast';
import {resolveImportModule, type ModuleLoader, type ParsedModule} from './moduleLoader';

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
export type HttpMethod = Uppercase<(typeof HTTP_METHODS)[number]>;

export interface ClassInfo {
  name: string;
  module: string;
  path: string;
  /** 0-based */
  line: number;
  /** `ApiOwner` member name, eg `CRONS`, when the class body assigns `owner`. */
  owner?: string;
  publishStatus?: Partial<Record<HttpMethod, string>>;
  methods: Partial<Record<HttpMethod, number>>;
  bases: ClassInfo[];
  /** Base class expressions that did not resolve to a class in the workspace. */
  unresolvedBases: string[];
}

export interface MethodInfo {
  method: HttpMethod;
  /** The class that defines the handler, which may be a base or mixin. */
  definedBy: string;
  path: string;
  line: number;
  publishStatus?: string;
}

export interface EndpointInfo {
  className: string;
  path: string;
  line: number;
  methods: MethodInfo[];
  /** First `owner` in the MRO, other than the default on the root `Endpoint`. */
  owner?: {team: string; definedBy: string};
}

/** The root endpoint class; its `owner = ApiOwner.UNOWNED` is a default, not a choice. */
const DEFAULT_OWNER_CLASS = {module: 'sentry.api.base', name: 'Endpoint'};

/**
 * Finds endpoint classes by following imports, and reads `owner`,
 * `publish_status` and the HTTP handlers across the class and its bases.
 */
export class EndpointResolver {
  private classes = new Map<string, Promise<ClassInfo | undefined>>();

  constructor(private loader: ModuleLoader) {}

  async resolve(className: string, module: string): Promise<EndpointInfo | undefined> {
    const info = await this.findClass(module, className);
    if (!info) {
      return undefined;
    }
    const mro = linearize(info);
    const methods: MethodInfo[] = [];
    const publishStatus = mro.find(cls => cls.publishStatus)?.publishStatus ?? {};
    for (const lower of HTTP_METHODS) {
      const method = lower.toUpperCase() as HttpMethod;
      const definer = mro.find(cls => cls.methods[method] !== undefined);
      if (definer) {
        methods.push({
          method,
          definedBy: definer.name,
          path: definer.path,
          line: definer.methods[method]!,
          publishStatus: publishStatus[method],
        });
      }
    }
    const ownerClass = mro.find(cls => cls.owner !== undefined);
    const isDefault = ownerClass?.module === DEFAULT_OWNER_CLASS.module && ownerClass.name === DEFAULT_OWNER_CLASS.name;
    return {
      className: info.name,
      path: info.path,
      line: info.line,
      methods,
      owner: ownerClass && !isDefault ? {team: ownerClass.owner!, definedBy: ownerClass.name} : undefined,
    };
  }

  findClass(module: string, name: string, depth = 0): Promise<ClassInfo | undefined> {
    const key = `${module}:${name}`;
    let found = this.classes.get(key);
    if (!found) {
      found = depth > 8 ? Promise.resolve(undefined) : this.lookupClass(module, name, depth);
      this.classes.set(key, found);
    }
    return found;
  }

  private async lookupClass(moduleName: string, name: string, depth: number): Promise<ClassInfo | undefined> {
    const module = await this.loader.load(moduleName);
    if (!module) {
      return undefined;
    }
    const classDef = findLast(module.body, (stmt): stmt is Extract<Stmt, {kind: 'class'}> => stmt.kind === 'class' && stmt.name === name);
    if (classDef) {
      return this.readClass(module, classDef, depth);
    }
    // Re-exported, eg from a package `__init__.py`.
    const imported = importedName(module, name);
    if (imported) {
      return this.findClass(imported.module, imported.name, depth + 1);
    }
    for (const stmt of module.body) {
      if (stmt.kind === 'importFrom' && stmt.names.some(n => n.name === '*')) {
        const found = await this.findClass(resolveImportModule(module, stmt.module, stmt.level), name, depth + 1);
        if (found) {
          return found;
        }
      }
    }
    return undefined;
  }

  private async readClass(module: ParsedModule, classDef: Extract<Stmt, {kind: 'class'}>, depth: number): Promise<ClassInfo> {
    const info: ClassInfo = {
      name: classDef.name,
      module: module.name,
      path: module.path,
      line: classDef.line,
      methods: {},
      bases: [],
      unresolvedBases: [],
    };
    for (const stmt of classDef.body) {
      if (stmt.kind === 'def') {
        const method = stmt.name.toUpperCase() as HttpMethod;
        if ((HTTP_METHODS as readonly string[]).includes(stmt.name)) {
          info.methods[method] = stmt.line;
        }
      } else if (stmt.kind === 'assign' && stmt.target === 'owner') {
        info.owner = enumMember(stmt.value) ?? 'UNKNOWN';
      } else if (stmt.kind === 'assign' && stmt.target === 'publish_status') {
        info.publishStatus = publishStatus(stmt.value);
      }
    }
    for (const base of classDef.bases) {
      const target = baseTarget(module, base, classDef.name);
      const resolved = target ? await this.findClass(target.module, target.name, depth + 1) : undefined;
      if (resolved) {
        info.bases.push(resolved);
      } else {
        info.unresolvedBases.push(exprText(base));
      }
    }
    return info;
  }
}

function findLast<T, S extends T>(items: T[], predicate: (item: T) => item is S): S | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (predicate(item)) {
      return item;
    }
  }
  return undefined;
}

/** Where `name` comes from when the module imports it. */
function importedName(module: ParsedModule, name: string): {module: string; name: string} | undefined {
  for (const stmt of module.body) {
    if (stmt.kind === 'importFrom') {
      const match = stmt.names.find(n => (n.asName ?? n.name) === name);
      if (match) {
        return {module: resolveImportModule(module, stmt.module, stmt.level), name: match.name};
      }
    }
  }
  return undefined;
}

function moduleAlias(module: ParsedModule, alias: string): string | undefined {
  for (const stmt of module.body) {
    if (stmt.kind === 'import' && (stmt.asName ?? stmt.module.split('.')[0]) === alias) {
      return stmt.asName ? stmt.module : alias;
    }
    if (stmt.kind === 'importFrom') {
      const match = stmt.names.find(n => (n.asName ?? n.name) === alias);
      if (match) {
        // `from sentry.api import base` makes `base` a module.
        const parent = resolveImportModule(module, stmt.module, stmt.level);
        return parent ? `${parent}.${match.name}` : match.name;
      }
    }
  }
  return undefined;
}

function baseTarget(module: ParsedModule, base: Expr, ownName: string): {module: string; name: string} | undefined {
  if (base.kind === 'subscript') {
    // Generic bases such as `Foo[Bar]`.
    return baseTarget(module, base.value, ownName);
  }
  if (base.kind === 'name') {
    const hasLocal = base.id !== ownName && module.body.some(stmt => stmt.kind === 'class' && stmt.name === base.id);
    if (hasLocal) {
      return {module: module.name, name: base.id};
    }
    return importedName(module, base.id);
  }
  if (base.kind === 'attr') {
    const path = attrPath(base);
    if (!path) {
      return undefined;
    }
    const [head, ...rest] = path;
    const headModule = moduleAlias(module, head);
    if (!headModule) {
      return undefined;
    }
    return {module: [headModule, ...rest.slice(0, -1)].join('.'), name: rest[rest.length - 1]};
  }
  return undefined;
}

function attrPath(expr: Expr): string[] | undefined {
  if (expr.kind === 'name') {
    return [expr.id];
  }
  if (expr.kind === 'attr') {
    const head = attrPath(expr.value);
    return head ? [...head, expr.attr] : undefined;
  }
  return undefined;
}

/** Reads `{"GET": ApiPublishStatus.PUBLIC}` or `dict.fromkeys(("GET", "PUT"), ApiPublishStatus.PRIVATE)`. */
function publishStatus(expr: Expr): Partial<Record<HttpMethod, string>> {
  const status: Partial<Record<HttpMethod, string>> = {};
  if (expr.kind === 'dict') {
    for (const {key, value} of expr.entries) {
      if (key.kind === 'str') {
        status[key.value.toUpperCase() as HttpMethod] = enumMember(value) ?? 'UNKNOWN';
      }
    }
  } else if (expr.kind === 'call' && attrPath(expr.func)?.join('.') === 'dict.fromkeys') {
    const [keys, value] = expr.args.map(arg => arg.value);
    if (keys && (keys.kind === 'tuple' || keys.kind === 'list')) {
      for (const item of keys.items) {
        if (item.value.kind === 'str') {
          status[item.value.value.toUpperCase() as HttpMethod] = (value && enumMember(value)) ?? 'UNKNOWN';
        }
      }
    }
  }
  return status;
}

/** `ApiOwner.CRONS` → `CRONS` */
function enumMember(expr: Expr): string | undefined {
  return expr.kind === 'attr' ? expr.attr : undefined;
}

function exprText(expr: Expr): string {
  return attrPath(expr)?.join('.') ?? expr.kind;
}

/** C3 linearization, so mixins listed after a base win over the root `Endpoint`. */
export function linearize(cls: ClassInfo, seen = new Set<ClassInfo>()): ClassInfo[] {
  if (seen.has(cls)) {
    return [cls];
  }
  seen.add(cls);
  const sequences = [...cls.bases.map(base => linearize(base, new Set(seen))), [...cls.bases]].filter(seq => seq.length);
  const result = [cls];
  while (sequences.length) {
    const candidate = sequences
      .map(seq => seq[0])
      .find(head => !sequences.some(seq => seq.indexOf(head) > 0));
    if (!candidate) {
      // Inconsistent hierarchy: fall back to depth-first order.
      for (const seq of sequences) {
        for (const item of seq) {
          if (!result.includes(item)) {
            result.push(item);
          }
        }
      }
      break;
    }
    result.push(candidate);
    for (const seq of sequences) {
      if (seq[0] === candidate) {
        seq.shift();
      }
    }
    for (let i = sequences.length - 1; i >= 0; i--) {
      if (!sequences[i].length) {
        sequences.splice(i, 1);
      }
    }
  }
  return result;
}
