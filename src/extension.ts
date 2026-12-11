import * as vscode from 'vscode';
import {findComponent} from './pageRoutes/analyzePages';
import {primaryRoute} from './pageRoutes/filter';
import {
  EndpointsByNameProvider,
  EndpointsByOwnerProvider,
  EndpointsTreeProvider,
  PageRoutesByNameProvider,
  PageRoutesTreeProvider,
} from './providers/routeTreeProviders';
import type {Route} from './routes/analyze';
import AnalysisStore from './stores/analysisStore';
import {endpointAnalyzer, pageAnalyzer} from './stores/analyzers';
import FilterStore from './stores/filterStore';
import {openAt, type TreeElement} from './treeview/elements';
import {flushSentry, initializeSentry, reportErrors} from './utils/sentry';

export function activate(context: vscode.ExtensionContext) {
  initializeSentry();
  const output = vscode.window.createOutputChannel('Sentry Routes');
  const endpoints = new AnalysisStore(endpointAnalyzer, output);
  const pages = new AnalysisStore(pageAnalyzer, output);
  const endpointFilter = new FilterStore('sentryRoutesExplorer.hasFilter');
  const pageFilter = new FilterStore('sentryRoutesExplorer.hasPageFilter');

  const ownerProvider = new EndpointsByOwnerProvider(endpoints, endpointFilter);
  const views = [
    {id: 'sentryEndpointsTree', provider: new EndpointsTreeProvider(endpoints, endpointFilter), filter: endpointFilter, unit: 'endpoints'},
    {id: 'sentryEndpointsByName', provider: new EndpointsByNameProvider(endpoints, endpointFilter), filter: endpointFilter, unit: 'endpoints'},
    {id: 'sentryEndpointsByOwner', provider: ownerProvider, filter: endpointFilter, unit: 'endpoints'},
    {id: 'sentryPageRoutesTree', provider: new PageRoutesTreeProvider(pages, pageFilter), filter: pageFilter, unit: 'routes'},
    {id: 'sentryPageRoutesByName', provider: new PageRoutesByNameProvider(pages, pageFilter), filter: pageFilter, unit: 'routes'},
  ];
  for (const {id, provider, filter, unit} of views) {
    const view = vscode.window.createTreeView(id, {treeDataProvider: provider, showCollapseAll: true});
    provider.onDidChangeCounts(() => {
      const counts = provider.lastCounts;
      view.description = filter.text ? `${counts.shown} of ${counts.total}` : `${counts.total} ${unit}`;
      view.message = filter.text ? `Filter: ${filter.text}` : undefined;
    });
    context.subscriptions.push(provider, view);
  }

  const routeOf = (element?: TreeElement): Route | undefined => {
    if (element?.kind === 'route') {
      return element.route;
    }
    if (element?.kind === 'segment' && element.node.routes.length === 1) {
      return element.node.routes[0];
    }
    return undefined;
  };
  const pageOf = (element?: TreeElement) => {
    if (element?.kind === 'page') {
      return element.route;
    }
    if (element?.kind === 'pageSegment') {
      // The same route the row is drawn from, so its actions match what it shows.
      return primaryRoute(element.node.routes);
    }
    return undefined;
  };
  const open = (root: vscode.Uri, path: string, line: number) => {
    const {command, arguments: args} = openAt(root, path, line);
    return vscode.commands.executeCommand(command, ...(args ?? []));
  };

  // Start parsing now so the views are ready when first opened.
  void endpoints.getAnalyses();
  void pages.getAnalyses();

  context.subscriptions.push(
    output,
    endpointFilter,
    pageFilter,
    ...endpoints.register(),
    ...pages.register(),
    registerCommand('sentry-routes-explorer.filter', async () => {
      const text = await vscode.window.showInputBox({
        title: 'Filter Sentry endpoints',
        prompt: 'Words match the path, endpoint class, URL name or owner. Use owner:NAME to match only the owner.',
        value: endpointFilter.text,
      });
      if (text !== undefined) {
        endpointFilter.set(text);
      }
    }),
    registerCommand('sentry-routes-explorer.filterByOwner', async () => {
      const choices = await ownerProvider.ownerChoices();
      const picked = await vscode.window.showQuickPick(
        choices.map(choice => ({
          label: choice.label,
          description: `${choice.count} endpoints${choice.key !== choice.label ? ` · ${choice.key}` : ''}`,
          key: choice.key,
        })),
        {title: 'Filter Sentry endpoints by owner', matchOnDescription: true},
      );
      if (picked) {
        endpointFilter.set(`owner:${picked.key.replace(/\s+/g, '')}`);
      }
    }),
    registerCommand('sentry-routes-explorer.clearFilter', () => endpointFilter.set('')),
    registerCommand('sentry-routes-explorer.filterPageRoutes', async () => {
      const text = await vscode.window.showInputBox({
        title: 'Filter Sentry page routes',
        prompt: 'Words match the path, component, route name or redirect target. `redirect` lists the redirects.',
        value: pageFilter.text,
      });
      if (text !== undefined) {
        pageFilter.set(text);
      }
    }),
    registerCommand('sentry-routes-explorer.clearPageRoutesFilter', () => pageFilter.set('')),
    registerCommand('sentry-routes-explorer.refresh', () => {
      endpoints.refreshAll();
      pages.refreshAll();
    }),
    registerCommand('sentry-routes-explorer.openEndpoint', (element?: TreeElement) => {
      const route = routeOf(element);
      if (element && route?.endpoint) {
        return open(element.root, route.endpoint.path, route.endpoint.line);
      }
    }),
    registerCommand('sentry-routes-explorer.openUrlPattern', (element?: TreeElement) => {
      const route = routeOf(element);
      if (element && route) {
        return open(element.root, route.pattern.path, route.pattern.line);
      }
    }),
    registerCommand('sentry-routes-explorer.openRouteDefinition', (element?: TreeElement) => {
      const route = pageOf(element);
      if (element && route) {
        return open(element.root, route.definition.path, route.definition.line);
      }
    }),
    registerCommand('sentry-routes-explorer.openRouteComponent', async (element?: TreeElement) => {
      const route = pageOf(element);
      const loader = element && pages.loaderFor(element.root);
      if (!element || !route?.component || !loader) {
        return;
      }
      const location = await findComponent(loader, route.component);
      if (!location) {
        void vscode.window.showWarningMessage(`Cannot find ${route.component.specifier ?? route.component.label} in the workspace.`);
        return;
      }
      return open(element.root, location.path, location.line);
    }),
    registerCommand('sentry-routes-explorer.copyPath', (element?: TreeElement) => {
      const path = routeOf(element)?.path ?? pageOf(element)?.path;
      if (path) {
        return vscode.env.clipboard.writeText(path);
      }
    }),
  );
}

function registerCommand<A extends unknown[]>(name: string, fn: (...args: A) => unknown): vscode.Disposable {
  return vscode.commands.registerCommand(name, reportErrors(name, fn));
}

export function deactivate() {
  return flushSentry();
}
