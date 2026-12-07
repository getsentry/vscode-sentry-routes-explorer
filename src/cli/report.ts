import {readFile, writeFile} from 'node:fs/promises';
import * as path from 'node:path';
import {analyzePages} from '../pageRoutes/analyzePages';
import {JsModuleLoader} from '../pageRoutes/jsModules';
import {compareRouteMap, type RouteMapRecord} from '../pageRoutes/routeMap';
import {analyze} from '../routes/analyze';
import {ModuleLoader} from '../routes/moduleLoader';

/**
 * Usage: node dist/cli/report.js <path-to-sentry-checkout> [--verbose] [--json=<file>]
 *   [--pages-json=<file>] [--route-map=<routeMap.json>] [--check]
 * Prints the same counts the extension computes. `--route-map` compares the
 * page routes with the JSON from sentry's `generateRouteMap.spec.tsx`.
 * `--check` exits non-zero unless every path in `KNOWN_PATHS` is found and
 * nothing failed to resolve.
 */
/** Long-lived paths, including ones that getsentry's `routes:*` hooks add, to catch a parser regression. */
const KNOWN_PATHS = {
  endpoints: ['/api/0/organizations/{organization_id_or_slug}/', '/api/0/projects/{organization_id_or_slug}/{project_id_or_slug}/'],
  pages: [
    '/organizations/:orgId/issues/',
    '/organizations/:orgId/issues/:groupId/events/:eventId/',
    '/settings/:orgId/projects/',
    '/settings/:orgId/billing/overview/',
    '/settings/:orgId/seer/',
    '/organizations/:orgId/stats/seer/',
    '/checkout/:orgId/',
    '/_admin/customers/',
  ],
};

async function main() {
  const args = process.argv.slice(2);
  const root = path.resolve(args.find(arg => !arg.startsWith('--')) ?? '.');
  const verbose = args.includes('--verbose');
  const option = (name: string) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const jsonFile = option('json');
  const pagesJsonFile = option('pages-json');
  const routeMapFile = option('route-map');
  const check = args.includes('--check');
  const failures: string[] = [];

  const read = async (relPath: string) => {
    try {
      return await readFile(path.join(root, relPath), 'utf8');
    } catch {
      return undefined;
    }
  };

  const started = Date.now();
  const analysis = await analyze(new ModuleLoader({read}), read);
  const elapsed = Date.now() - started;

  const routes = analysis.routes;
  if (jsonFile) {
    await writeFile(jsonFile, JSON.stringify(routes, null, 2));
  }
  const unresolved = routes.filter(route => !route.endpoint);
  const endpoints = new Map(routes.filter(r => r.endpoint).map(r => [`${r.endpoint!.path}:${r.endpoint!.className}`, r]));
  const bySource = new Map<string, number>();
  for (const route of endpoints.values()) {
    bySource.set(route.owner.source, (bySource.get(route.owner.source) ?? 0) + 1);
  }
  const byOwner = new Map<string, number>();
  for (const route of routes) {
    byOwner.set(route.owner.team, (byOwner.get(route.owner.team) ?? 0) + 1);
  }

  console.log(`Analyzed ${root} in ${elapsed}ms`);
  console.log(`URL modules: ${analysis.urlModules.length}`);
  for (const module of analysis.urlModules) {
    console.log(`  ${module}`);
  }
  console.log(`Endpoints: ${routes.length}`);
  console.log(`Endpoints with no resolved endpoint class: ${unresolved.length}`);
  for (const route of unresolved) {
    console.log(`  ${route.path}  ${route.problem}  (${route.pattern.path}:${route.pattern.line + 1})`);
  }
  console.log(`Distinct endpoint classes: ${endpoints.size}`);
  console.log(`Endpoint owner source: ${[...bySource].map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`Endpoints with no owner (no class owner, no CODEOWNERS): ${bySource.get('none') ?? 0}`);
  console.log(`Evaluation problems: ${analysis.problems.length}`);
  for (const problem of analysis.problems) {
    console.log(`  ${problem.message}  (${problem.location.path}:${problem.location.line + 1})`);
  }
  if (verbose) {
    console.log('Endpoints by owner:');
    for (const [owner, count] of [...byOwner].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${owner}: ${count}`);
    }
    const noMethods = routes.filter(r => r.endpoint && r.endpoint.methods.length === 0);
    console.log(`Endpoints with no GET/POST/PUT/PATCH/DELETE found: ${noMethods.length}`);
    for (const route of noMethods) {
      console.log(`  ${route.path}  ${route.endpoint!.className}  (${route.endpoint!.path})`);
    }
    for (const route of endpoints.values()) {
      if (route.owner.source === 'codeowners' || route.owner.source === 'none') {
        console.log(`  [${route.owner.source}] ${route.endpoint!.className} → ${route.owner.team} (${route.endpoint!.path})`);
      }
    }
  }

  const pagesStarted = Date.now();
  const pages = await analyzePages(new JsModuleLoader({read}));
  const listed = pages.routes.filter(route => route.kind !== 'layout');
  if (pagesJsonFile) {
    await writeFile(pagesJsonFile, JSON.stringify(pages.routes, null, 2));
  }
  console.log(`\nAnalyzed page routes in ${Date.now() - pagesStarted}ms, from ${pages.files.size} files`);
  for (const app of new Set(listed.map(route => route.app))) {
    const ofApp = listed.filter(route => route.app === app);
    const count = (kind: string) => ofApp.filter(route => route.kind === kind).length;
    console.log(`  ${app}: ${ofApp.length} routes (${count('page')} pages, ${count('redirect')} redirects, ${count('group')} path-only groups)`);
  }
  console.log(`Page route problems: ${pages.problems.length}`);
  for (const problem of pages.problems) {
    console.log(`  ${problem.message}${problem.location ? `  (${problem.location.path}:${problem.location.line + 1})` : ''}`);
  }
  if (routeMapFile) {
    const map = JSON.parse(await readFile(routeMapFile, 'utf8')) as {routes: RouteMapRecord[]};
    const diff = compareRouteMap(pages.routes, map.routes);
    console.log(`Route map: ${diff.theirs} records, ours: ${diff.ours}, missing: ${diff.missing.length}, extra: ${diff.extra.length}`);
    diff.missing.forEach(record => console.log(`  - ${record}`));
    diff.extra.forEach(record => console.log(`  + ${record}`));
  }

  if (check) {
    const endpointPaths = new Set(routes.map(route => route.path));
    const pagePaths = new Set(listed.map(route => route.path));
    failures.push(...KNOWN_PATHS.endpoints.filter(path => !endpointPaths.has(path)).map(path => `missing endpoint ${path}`));
    failures.push(...KNOWN_PATHS.pages.filter(path => !pagePaths.has(path)).map(path => `missing page route ${path}`));
    if (unresolved.length || analysis.problems.length) {
      failures.push(`${unresolved.length} unresolved endpoints, ${analysis.problems.length} URL problems`);
    }
    if (pages.problems.length) {
      failures.push(`${pages.problems.length} page route problems`);
    }
    console.log(failures.length ? `\nCheck failed:\n${failures.map(f => `  ${f}`).join('\n')}` : '\nCheck passed');
    process.exitCode = failures.length ? 1 : 0;
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
