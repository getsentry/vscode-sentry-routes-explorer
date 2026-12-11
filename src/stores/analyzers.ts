import {analyze, type Analysis} from '../routes/analyze';
import {ModuleLoader} from '../routes/moduleLoader';
import {analyzePages, type PageAnalysis} from '../pageRoutes/analyzePages';
import {JsModuleLoader} from '../pageRoutes/jsModules';
import type {Analyzer} from './analysisStore';

export const endpointAnalyzer: Analyzer<ModuleLoader, Analysis> = {
  name: 'endpoints',
  marker: 'src/sentry/api/urls.py',
  watchGlob: '**/{*.py,CODEOWNERS}',
  createLoader: read => new ModuleLoader({read}),
  analyze,
  affects: relPath => relPath.endsWith('urls.py') || relPath === '.github/CODEOWNERS',
  summarize(analysis, elapsedMs) {
    const unresolved = analysis.routes.filter(route => !route.endpoint);
    return [
      `${analysis.urlModules.length} URL modules, ${analysis.routes.length} endpoints, ` +
        `${unresolved.length} without an endpoint class, ${analysis.problems.length} problems (${elapsedMs}ms)`,
      ...unresolved.map(route => `  ${route.path}: ${route.problem}`),
      ...analysis.problems.map(problem => `  ${problem.location.path}:${problem.location.line + 1}: ${problem.message}`),
    ];
  },
};

export const pageAnalyzer: Analyzer<JsModuleLoader, PageAnalysis> = {
  name: 'page routes',
  marker: 'static/app/router/routes.tsx',
  watchGlob: '**/static/**/*.{ts,tsx}',
  createLoader: read => new JsModuleLoader({read}),
  analyze: loader => analyzePages(loader),
  affects: () => false,
  summarize(analysis, elapsedMs) {
    const shown = analysis.routes.filter(route => route.kind !== 'layout');
    const redirects = shown.filter(route => route.kind === 'redirect').length;
    return [
      `${shown.length} page routes (${redirects} redirects) from ${analysis.files.size} files, ` +
        `${analysis.problems.length} problems (${elapsedMs}ms)`,
      ...analysis.problems.map(problem => `  ${problem.location ? `${problem.location.path}:${problem.location.line + 1}: ` : ''}${problem.message}`),
    ];
  },
};
