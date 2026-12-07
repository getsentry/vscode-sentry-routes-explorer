import * as vscode from 'vscode';
import {ByOwnerTreeProvider, RoutesTreeProvider} from './providers/routeTreeProviders';
import type {Route} from './routes/analyze';
import FilterStore from './stores/filterStore';
import RouteStore from './stores/routeStore';
import {openAt, type TreeElement} from './treeview/elements';
import {flushSentry, initializeSentry, reportErrors} from './utils/sentry';

export function activate(context: vscode.ExtensionContext) {
  initializeSentry();
  const output = vscode.window.createOutputChannel('Sentry Routes');
  const store = new RouteStore(output);
  const filter = new FilterStore();
  const routesProvider = new RoutesTreeProvider(store, filter);
  const ownerProvider = new ByOwnerTreeProvider(store, filter);

  const routesView = vscode.window.createTreeView('sentryRoutesTree', {treeDataProvider: routesProvider, showCollapseAll: true});
  const ownerView = vscode.window.createTreeView('sentryRoutesByOwner', {treeDataProvider: ownerProvider, showCollapseAll: true});

  const describe = (view: vscode.TreeView<TreeElement>, counts: {shown: number; total: number}) => {
    view.description = filter.text ? `${counts.shown} of ${counts.total}` : `${counts.total} routes`;
    view.message = filter.text ? `Filter: ${filter.text}` : undefined;
  };
  routesProvider.onDidChangeCounts(() => describe(routesView, routesProvider.lastCounts));
  ownerProvider.onDidChangeCounts(() => describe(ownerView, ownerProvider.lastCounts));

  const routeOf = (element?: TreeElement): Route | undefined => {
    if (element?.kind === 'route') {
      return element.route;
    }
    if (element?.kind === 'segment' && element.node.routes.length === 1) {
      return element.node.routes[0];
    }
    return undefined;
  };

  // Start parsing now so the views are ready when first opened.
  void store.getAnalyses();

  context.subscriptions.push(
    output,
    filter,
    routesProvider,
    ownerProvider,
    routesView,
    ownerView,
    ...store.register(),
    registerCommand('sentry-routes-explorer.filter', async () => {
      const text = await vscode.window.showInputBox({
        title: 'Filter Sentry routes',
        prompt: 'Words match the path, endpoint class, URL name or owner. Use owner:NAME to match only the owner.',
        value: filter.text,
      });
      if (text !== undefined) {
        filter.set(text);
      }
    }),
    registerCommand('sentry-routes-explorer.filterByOwner', async () => {
      const choices = await ownerProvider.ownerChoices();
      const picked = await vscode.window.showQuickPick(
        choices.map(choice => ({
          label: choice.label,
          description: `${choice.count} routes${choice.key !== choice.label ? ` · ${choice.key}` : ''}`,
          key: choice.key,
        })),
        {title: 'Filter Sentry routes by owner', matchOnDescription: true},
      );
      if (picked) {
        filter.set(`owner:${picked.key.replace(/\s+/g, '')}`);
      }
    }),
    registerCommand('sentry-routes-explorer.clearFilter', () => filter.set('')),
    registerCommand('sentry-routes-explorer.refresh', () => store.refreshAll()),
    registerCommand('sentry-routes-explorer.openEndpoint', (element?: TreeElement) => {
      const route = routeOf(element);
      if (element && route?.endpoint) {
        const {command, arguments: args} = openAt(element.root, route.endpoint.path, route.endpoint.line);
        return vscode.commands.executeCommand(command, ...(args ?? []));
      }
    }),
    registerCommand('sentry-routes-explorer.openUrlPattern', (element?: TreeElement) => {
      const route = routeOf(element);
      if (element && route) {
        const {command, arguments: args} = openAt(element.root, route.pattern.path, route.pattern.line);
        return vscode.commands.executeCommand(command, ...(args ?? []));
      }
    }),
    registerCommand('sentry-routes-explorer.copyPath', (element?: TreeElement) => {
      const route = routeOf(element);
      if (route) {
        return vscode.env.clipboard.writeText(route.path);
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
