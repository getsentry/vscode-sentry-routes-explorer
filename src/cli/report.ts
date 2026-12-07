import {readFile, writeFile} from 'node:fs/promises';
import * as path from 'node:path';
import {analyze} from '../routes/analyze';
import {ModuleLoader} from '../routes/moduleLoader';

/**
 * Usage: node dist/cli/report.js <path-to-sentry-checkout> [--verbose] [--json=<file>]
 * Prints the same counts the extension computes.
 */
async function main() {
  const args = process.argv.slice(2);
  const root = path.resolve(args.find(arg => !arg.startsWith('--')) ?? '.');
  const verbose = args.includes('--verbose');
  const jsonFile = args.find(arg => arg.startsWith('--json='))?.slice('--json='.length);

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
  console.log(`Routes: ${routes.length}`);
  console.log(`Routes with no resolved endpoint: ${unresolved.length}`);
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
    console.log('Routes by owner:');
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
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
