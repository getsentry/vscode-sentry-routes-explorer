import * as ts from 'typescript';
import type {Location} from '../routes/evaluateUrls';
import {ImportRef, JsEvaluator, JsFunction, JsObject, LazyComponent, locationOf, Unknown, type Natives, type Value} from './evaluate';
import type {JsModuleLoader} from './jsModules';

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
      return {label: value.specifier, specifier: value.specifier, fromPath: value.fromPath, line: value.loc.line, lazy: true};
    }
    if (value instanceof ImportRef) {
      return {label: value.displayName, specifier: value.specifier, fromPath: value.fromPath, lazy: false};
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
  const module = component.lazy ? undefined : await loader.load(path);
  const declaration = module?.source.statements.find(stmt => declares(stmt, component.label));
  return {path, line: declaration ? locationOf(declaration, path).line : 0};
}

function declares(stmt: ts.Statement, name: string): boolean {
  if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name?.text === name) {
    return true;
  }
  return ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(decl => ts.isIdentifier(decl.name) && decl.name.text === name);
}
