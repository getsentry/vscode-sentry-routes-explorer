import type {Stmt} from '../python/ast';
import {CodeOwners} from './codeowners';
import {EndpointResolver, type MethodInfo} from './endpoints';
import {UrlEvaluator, type Location, type UrlProblem} from './evaluateUrls';
import type {ModuleLoader} from './moduleLoader';
import {prettyPath} from './routePath';

export const ROOT_URL_MODULE = 'sentry.api.urls';
/** `sentry.web.urls` mounts `sentry.api.urls` here. */
export const API_PREFIX = '/api/0/';
const API_OWNERS_MODULE = 'sentry.api.api_owners';
const CODEOWNERS_PATH = '.github/CODEOWNERS';

export type OwnerSource = 'class' | 'inherited' | 'codeowners' | 'none';

export interface Owner {
  /** `ApiOwner` member name as written, or a CODEOWNERS team that maps to none. */
  team: string;
  /**
   * The `ApiOwner` value (a GitHub team slug). Members can share a value, eg
   * `FLAG` and `REPLAY`, so group on this rather than on `team`.
   */
  slug?: string;
  source: OwnerSource;
  /** The class that set `owner`, or the CODEOWNERS team. */
  via?: string;
}

export interface Route {
  path: string;
  name?: string;
  pattern: Location;
  viewName?: string;
  endpoint?: {
    className: string;
    path: string;
    line: number;
    methods: MethodInfo[];
  };
  owner: Owner;
  /** Why `endpoint` is missing. */
  problem?: string;
}

export interface Analysis {
  urlModules: string[];
  routes: Route[];
  problems: UrlProblem[];
  /** Every file read, so a change to any of them can trigger a refresh. */
  files: Set<string>;
}

export async function analyze(loader: ModuleLoader, readFile: (path: string) => Promise<string | undefined>): Promise<Analysis> {
  const tree = await new UrlEvaluator(loader).evaluate(ROOT_URL_MODULE);
  const resolver = new EndpointResolver(loader);
  const codeowners = new CodeOwners((await readFile(CODEOWNERS_PATH)) ?? '');
  const apiOwners = await apiOwnerValues(loader);

  const routes = await Promise.all(
    tree.routes.map(async (raw): Promise<Route> => {
      const route: Route = {
        path: prettyPath(API_PREFIX, raw.pieces),
        name: raw.name,
        pattern: raw.location,
        viewName: raw.view?.className,
        owner: {team: 'UNOWNED', source: 'none'},
      };
      if (!raw.view) {
        route.problem = `View is not a class's as_view(): ${raw.viewProblem}`;
        return route;
      }
      const endpoint = await resolver.resolve(raw.view.className, raw.view.module);
      if (!endpoint) {
        route.problem = `Class ${raw.view.className} not found in ${raw.view.module}`;
        return route;
      }
      route.endpoint = endpoint;
      if (endpoint.owner) {
        route.owner = {
          team: endpoint.owner.team,
          slug: apiOwners.memberToValue.get(endpoint.owner.team),
          source: endpoint.owner.definedBy === endpoint.className ? 'class' : 'inherited',
          via: endpoint.owner.definedBy,
        };
      } else {
        const [team] = codeowners.ownersOf(endpoint.path);
        if (team) {
          const slug = team.replace(/^@[^/]+\//, '');
          const member = apiOwners.valueToMember.get(slug);
          route.owner = {team: member ?? team, slug: member ? slug : undefined, source: 'codeowners', via: team};
        }
      }
      return route;
    }),
  );

  return {
    urlModules: tree.urlModules,
    routes,
    problems: tree.problems,
    files: new Set([...loader.loadedFiles(), CODEOWNERS_PATH]),
  };
}

/** Reads the `ApiOwner` enum: member names and their values (GitHub team slugs). */
async function apiOwnerValues(loader: ModuleLoader) {
  const module = await loader.load(API_OWNERS_MODULE);
  const memberToValue = new Map<string, string>();
  const valueToMember = new Map<string, string>();
  const enumClass = module?.body.find((stmt): stmt is Extract<Stmt, {kind: 'class'}> => stmt.kind === 'class' && stmt.name === 'ApiOwner');
  for (const stmt of enumClass?.body ?? []) {
    if (stmt.kind === 'assign' && stmt.value.kind === 'str') {
      memberToValue.set(stmt.target, stmt.value.value);
      if (!valueToMember.has(stmt.value.value)) {
        valueToMember.set(stmt.value.value, stmt.target);
      }
    }
  }
  return {memberToValue, valueToMember};
}
