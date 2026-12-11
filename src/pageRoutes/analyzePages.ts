import * as ts from 'typescript';
import type {Location} from '../routes/evaluateUrls';
import {ImportRef, JsEvaluator, JsFunction, JsObject, LazyComponent, locationOf, Unknown, type Natives, type Value} from './evaluate';
import type {JsModule, JsModuleLoader} from './jsModules';

/** A route tree and the function or constant in its file that builds it. */
export interface RouteSource {
  app: string;
  path: string;
  /** A top-level function to call, or a constant to read. */
  binding: string;
}

export const ROUTE_SOURCES: RouteSource[] = [
  {app: 'sentry', path: 'static/app/router/routes.tsx', binding: 'buildRoutes'},
  {app: 'admin', path: 'static/gsAdmin/routes.tsx', binding: 'routes'},
];

/** getsentry fills the `routes:*` hooks in sentry's tree from this object. */
const OVERRIDES = {path: 'static/gsApp/registerOverrides.tsx', binding: 'GETSENTRY_OVERRIDES'};

const ORG_PREFIX = '/organizations/:orgId';

export type PageRouteKind = 'page' | 'redirect' | 'group' | 'layout';

export interface PageComponent {
  /** Import name or module, eg `OrganizationLayout` or `sentry/views/issueList`. */
  label: string;
  /** The import specifier, resolved against `fromPath` when opened. */
  specifier?: string;
  /** The export the specifier provides: `default` for lazy imports. */
  imported?: string;
  fromPath: string;
  /** Set when the component is defined where it is used. */
  line?: number;
  lazy: boolean;
}

export interface PageRoute {
  /** The URL pattern, in the `/organizations/:orgId/` form for org routes. */
  path: string;
  /** The same route on a customer domain (`withOrgPath`), without the org prefix. */
  customerDomainPath?: string;
  /** Only registered on customer domains (`customerDomainOnlyRoute`). */
  customerDomainOnly: boolean;
  kind: PageRouteKind;
  index: boolean;
  redirectTo?: string;
  component?: PageComponent;
  name?: string;
  definition: Location;
  app: string;
}

export interface PageProblem {
  message: string;
  location?: Location;
}

export interface PageAnalysis {
  routes: PageRoute[];
  problems: PageProblem[];
  files: Set<string>;
}

export async function analyzePages(loader: JsModuleLoader, sources: RouteSource[] = ROUTE_SOURCES): Promise<PageAnalysis> {
  const problems: PageProblem[] = [];
  const evaluator: JsEvaluator = new JsEvaluator(loader, natives(() => evaluator));
  const routes: PageRoute[] = [];
  for (const source of sources) {
    if (!(await loader.load(source.path))) {
      continue;
    }
    let tree = await evaluator.force(await evaluator.binding(source.path, source.binding));
    if (tree instanceof JsFunction) {
      tree = await evaluator.call(tree, []);
    }
    await new RouteWalker(evaluator, source.app, routes, problems).walk(tree, {slug: '', domain: ''});
  }
  return {routes, problems, files: new Set(loader.loadedFiles())};
}

function natives(evaluator: () => JsEvaluator): Natives {
  const identity = async ([value]: Value[]) => value;
  return {
    // The walker reads `SentryRouteObject`s itself, so it needs them untranslated.
    translateSentryRoute: identity,
    memoize: identity,
    t: identity,
    getOverride: async ([name]) => {
      if (typeof name !== 'string') {
        return undefined;
      }
      const overrides = await evaluator().force(await evaluator().binding(OVERRIDES.path, OVERRIDES.binding));
      return overrides instanceof JsObject ? evaluator().force(overrides.props.get(name)) : undefined;
    },
  };
}

interface Prefix {
  /** Path without customer domains; null when the route only exists on them. */
  slug: string | null;
  /** Path on a customer domain. */
  domain: string;
}

class RouteWalker {
  constructor(
    private evaluator: JsEvaluator,
    private app: string,
    private routes: PageRoute[],
    private problems: PageProblem[],
  ) {}

  async walk(value: Value, prefix: Prefix): Promise<void> {
    const node = await this.evaluator.force(value);
    if (Array.isArray(node)) {
      for (const child of node) {
        await this.walk(child, prefix);
      }
      return;
    }
    if (node === undefined || node === null) {
      return;
    }
    if (!(node instanceof JsObject)) {
      this.problems.push({message: `Route is not an object: ${node instanceof Unknown ? node.reason : String(node)}`, location: node instanceof Unknown ? node.loc : undefined});
      return;
    }
    const get = (key: string) => this.evaluator.force(node.props.get(key));
    const path = await this.text(await get('path'), node, 'path');
    const index = (await get('index')) === true;
    const redirectTo = await this.text(await get('redirectTo'), node, 'redirectTo');
    const withOrgPath = (await get('withOrgPath')) === true;
    const customerDomainOnly = (await get('customerDomainOnlyRoute')) === true;
    const name = await get('name');
    const componentValue = node.props.get('component');

    const next: Prefix = {
      slug: customerDomainOnly || prefix.slug === null ? null : joinPath(prefix.slug, withOrgPath && path !== undefined ? ORG_PREFIX + path : path),
      domain: joinPath(prefix.domain, path),
    };

    const component = componentValue === undefined ? undefined : await this.component(componentValue, node);
    let kind: PageRouteKind | undefined;
    if (redirectTo !== undefined || (component && !component.lazy && isRedirectComponent(component.label))) {
      kind = 'redirect';
    } else if (component) {
      kind = path !== undefined || index ? 'page' : 'layout';
    } else if (path !== undefined) {
      kind = 'group';
    }
    if (kind) {
      this.routes.push({
        path: next.slug ?? next.domain,
        customerDomainPath: next.slug !== null && next.slug !== next.domain ? next.domain : undefined,
        customerDomainOnly: next.slug === null,
        kind,
        index,
        redirectTo,
        component,
        name: typeof name === 'string' ? name : undefined,
        definition: node.loc!,
        app: this.app,
      });
    }

    const children = await get('children');
    if (children !== undefined) {
      await this.walk(children, next);
    }
  }

  private async text(value: Value, node: JsObject, key: string): Promise<string | undefined> {
    if (value === undefined || typeof value === 'string') {
      return value;
    }
    this.problems.push({
      message: `\`${key}\` is not a string: ${value instanceof Unknown ? value.reason : typeof value}`,
      location: value instanceof Unknown && value.loc ? value.loc : node.loc,
    });
    return `{?}`;
  }

  private async component(value: Value, node: JsObject): Promise<PageComponent> {
    if (value instanceof LazyComponent) {
      return {label: value.specifier, specifier: value.specifier, imported: 'default', fromPath: value.fromPath, line: value.loc.line, lazy: true};
    }
    if (value instanceof ImportRef) {
      return {label: value.displayName, specifier: value.specifier, imported: value.imported, fromPath: value.fromPath, lazy: false};
    }
    if (value instanceof JsFunction) {
      return {label: value.name ?? 'component', fromPath: value.loc.path, line: value.loc.line, lazy: false};
    }
    const forced = await this.evaluator.force(value);
    if (forced !== value) {
      return this.component(forced, node);
    }
    this.problems.push({message: `Unrecognized component: ${value instanceof Unknown ? value.reason : typeof value}`, location: node.loc});
    return {label: '?', fromPath: node.loc!.path, line: node.loc!.line, lazy: false};
  }
}

/** react-router's rule: an absolute child path replaces the parent's, a relative one extends it. */
export function joinPath(parent: string, path: string | undefined): string {
  if (path === undefined || path === '') {
    return parent || '/';
  }
  if (path.startsWith('/')) {
    return path;
  }
  return (parent.endsWith('/') ? parent : parent + '/') + path;
}

/** Sentry treats these components as redirects too, eg `LegacyActivityDrawerRedirect`. */
function isRedirectComponent(label: string): boolean {
  return /redirect/i.test(label) || label === 'NoOp';
}

/** Where a route's component is declared, following its import. */
export async function findComponent(loader: JsModuleLoader, component: PageComponent): Promise<Location | undefined> {
  if (!component.specifier) {
    return {path: component.fromPath, line: component.line ?? 0};
  }
  const path = await loader.resolve(component.specifier, component.fromPath);
  if (!path) {
    return undefined;
  }
  const found = component.imported ? await new ExportFinder(loader).findExport(path, component.imported) : undefined;
  return found ?? {path, line: 0};
}

/** Re-exports and imports can loop, so the search gives up past this many files. */
const MAX_HOPS = 10;

/**
 * Follows an export to the class or function behind it, through re-exports,
 * imports and wrappers such as `export default withSubscription(Page)`.
 */
class ExportFinder {
  private hops = 0;

  constructor(private loader: JsModuleLoader) {}

  async findExport(path: string, name: string): Promise<Location | undefined> {
    const module = await this.enter(path);
    if (!module) {
      return undefined;
    }
    const starExports: string[] = [];
    for (const stmt of module.source.statements) {
      if (exportsDeclaration(stmt, name)) {
        return locationOf(stmt, path);
      }
      if (ts.isExportAssignment(stmt) && !stmt.isExportEquals && name === 'default') {
        return (await this.findExpression(module, stmt.expression)) ?? locationOf(stmt, path);
      }
      if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly) {
        continue;
      }
      const from = stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) ? stmt.moduleSpecifier.text : undefined;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        const element = stmt.exportClause.elements.find(el => el.name.text === name);
        if (element) {
          const local = (element.propertyName ?? element.name).text;
          const found = from ? await this.findImport(from, path, local) : await this.findLocal(module, local);
          return found ?? locationOf(stmt, path);
        }
      } else if (!stmt.exportClause && from) {
        starExports.push(from);
      }
    }
    // `export *` never provides `default`.
    if (name !== 'default') {
      for (const from of starExports) {
        const found = await this.findImport(from, path, name);
        if (found) {
          return found;
        }
      }
    }
    return undefined;
  }

  private async enter(path: string): Promise<JsModule | undefined> {
    return ++this.hops > MAX_HOPS ? undefined : this.loader.load(path);
  }

  private async findImport(specifier: string, fromPath: string, name: string): Promise<Location | undefined> {
    const path = await this.loader.resolve(specifier, fromPath);
    return path ? this.findExport(path, name) : undefined;
  }

  /** The component inside wrappers like `memo(X)`, `withTheme(X)` and `styled(X)`. */
  private async findExpression(module: JsModule, expr: ts.Expression): Promise<Location | undefined> {
    if (ts.isIdentifier(expr)) {
      return this.findLocal(module, expr.text);
    }
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
      return this.findExpression(module, expr.expression);
    }
    if (ts.isTaggedTemplateExpression(expr)) {
      return this.findExpression(module, expr.tag);
    }
    if (ts.isCallExpression(expr)) {
      for (const arg of expr.arguments) {
        const found = await this.findExpression(module, arg);
        if (found) {
          return found;
        }
      }
    }
    return undefined;
  }

  private async findLocal(module: JsModule, name: string): Promise<Location | undefined> {
    for (const stmt of module.source.statements) {
      if (declares(stmt, name)) {
        return locationOf(stmt, module.path);
      }
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const imported = importedName(stmt, name);
        if (imported) {
          return this.findImport(stmt.moduleSpecifier.text, module.path, imported);
        }
      }
    }
    return undefined;
  }
}

function hasModifier(stmt: ts.Statement, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(stmt) && (ts.getModifiers(stmt)?.some(m => m.kind === kind) ?? false);
}

function exportsDeclaration(stmt: ts.Statement, name: string): boolean {
  if (!hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
    return false;
  }
  if (hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)) {
    return name === 'default' && (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt));
  }
  return declares(stmt, name);
}

function declares(stmt: ts.Statement, name: string): boolean {
  if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name?.text === name) {
    return true;
  }
  return ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(decl => ts.isIdentifier(decl.name) && decl.name.text === name);
}

/** The name `local` has in the module it is imported from. */
function importedName(stmt: ts.ImportDeclaration, local: string): string | undefined {
  const clause = stmt.importClause;
  if (!clause || clause.isTypeOnly) {
    return undefined;
  }
  if (clause.name?.text === local) {
    return 'default';
  }
  if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    const element = clause.namedBindings.elements.find(el => el.name.text === local);
    return element ? (element.propertyName ?? element.name).text : undefined;
  }
  return undefined;
}
