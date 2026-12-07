import * as vscode from 'vscode';
import type {Route} from '../routes/analyze';
import {matchesFilter, NO_ENDPOINT_GROUP, ownerGroupKey} from '../routes/filter';
import {buildPathTree, countRoutes} from '../routes/pathTree';
import type FilterStore from '../stores/filterStore';
import type RouteStore from '../stores/routeStore';
import {methodElements, toTreeItem, type TreeElement} from '../treeview/elements';
import {getDisambiguatedLabel} from '../utils/getDisambiguatedLabel';

/** Expanding every match is only helpful while the result stays small. */
const AUTO_EXPAND_LIMIT = 60;

abstract class RouteTreeProvider implements vscode.TreeDataProvider<TreeElement> {
  private emitter = new vscode.EventEmitter<TreeElement | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** Set after each load so the view can show match counts. */
  lastCounts = {shown: 0, total: 0};
  private countsEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCounts = this.countsEmitter.event;

  constructor(
    protected store: RouteStore,
    protected filter: FilterStore,
  ) {
    store.onDidChange(() => this.emitter.fire());
    filter.onDidChange(() => this.emitter.fire());
  }

  getTreeItem(element: TreeElement): vscode.TreeItem {
    return toTreeItem(element);
  }

  async getChildren(element?: TreeElement): Promise<TreeElement[]> {
    if (element) {
      return this.childrenOf(element);
    }
    const analyses = await this.store.getAnalyses();
    let shown = 0;
    let total = 0;
    const perRoot = analyses.map(({root, analysis}) => {
      const routes = analysis.routes.filter(route => matchesFilter(route, this.filter.text));
      shown += routes.length;
      total += analysis.routes.length;
      return {root, routes};
    });
    this.lastCounts = {shown, total};
    this.countsEmitter.fire();
    const expand = this.filter.text.length > 0 && shown <= AUTO_EXPAND_LIMIT;
    if (perRoot.length === 1) {
      return this.topLevel(perRoot[0].root, perRoot[0].routes, expand);
    }
    const uris = perRoot.map(r => r.root);
    return perRoot.map(({root, routes}) => ({
      kind: 'root',
      root,
      label: getDisambiguatedLabel(root, uris),
      children: this.topLevel(root, routes, expand),
      count: routes.length,
    }));
  }

  protected abstract topLevel(root: vscode.Uri, routes: Route[], expand: boolean): TreeElement[];

  protected childrenOf(element: TreeElement): TreeElement[] {
    switch (element.kind) {
      case 'root':
        return element.children;
      case 'route':
        return methodElements(element.root, element.route);
      default:
        return [];
    }
  }

  dispose(): void {
    this.emitter.dispose();
    this.countsEmitter.dispose();
  }
}

export class RoutesTreeProvider extends RouteTreeProvider {
  protected topLevel(root: vscode.Uri, routes: Route[], expand: boolean): TreeElement[] {
    let node = buildPathTree(routes);
    // Every route starts with `/api/0/`; skip straight to the interesting part.
    while (node.routes.length === 0 && node.children.length === 1 && countRoutes(node) > 0 && ['', 'api', '0'].includes(node.children[0].segment)) {
      node = node.children[0];
    }
    return [
      ...node.routes.map((route): TreeElement => ({kind: 'route', root, route, showFullPath: true})),
      ...node.children.map((child): TreeElement => ({kind: 'segment', root, node: child, expand, filter: this.filter.text})),
    ];
  }

  protected childrenOf(element: TreeElement): TreeElement[] {
    if (element.kind !== 'segment') {
      return super.childrenOf(element);
    }
    const {node, root, expand, filter} = element;
    const own: TreeElement[] =
      node.routes.length === 1
        ? methodElements(root, node.routes[0])
        : node.routes.map(route => ({kind: 'route', root, route, showFullPath: false}));
    return [...own, ...node.children.map((child): TreeElement => ({kind: 'segment', root, node: child, expand, filter}))];
  }
}

export class ByOwnerTreeProvider extends RouteTreeProvider {
  protected topLevel(root: vscode.Uri, routes: Route[], expand: boolean): TreeElement[] {
    const groups = new Map<string, Route[]>();
    for (const route of routes) {
      const key = ownerGroupKey(route);
      groups.set(key, [...(groups.get(key) ?? []), route]);
    }
    return [...groups]
      .map(([key, members]): TreeElement => ({
        kind: 'owner',
        root,
        key,
        label: groupLabel(key, members),
        routes: members.toSorted((a, b) => a.path.localeCompare(b.path)),
        expand,
        filter: this.filter.text,
      }))
      .sort((a, b) => {
        // The unresolved group goes last so it reads as a footnote.
        const aLast = a.kind === 'owner' && a.key === NO_ENDPOINT_GROUP;
        const bLast = b.kind === 'owner' && b.key === NO_ENDPOINT_GROUP;
        if (aLast !== bLast) {
          return aLast ? 1 : -1;
        }
        return a.kind === 'owner' && b.kind === 'owner' ? a.label.localeCompare(b.label) : 0;
      });
  }

  protected childrenOf(element: TreeElement): TreeElement[] {
    if (element.kind === 'owner') {
      return element.routes.map(route => ({kind: 'route', root: element.root, route, showFullPath: true}));
    }
    return super.childrenOf(element);
  }

  /** Owner names with route counts, for the quick pick. */
  async ownerChoices(): Promise<Array<{key: string; label: string; count: number}>> {
    const analyses = await this.store.getAnalyses();
    const groups = new Map<string, Route[]>();
    for (const route of analyses.flatMap(a => a.analysis.routes)) {
      const key = ownerGroupKey(route);
      groups.set(key, [...(groups.get(key) ?? []), route]);
    }
    return [...groups]
      .map(([key, routes]) => ({key, label: groupLabel(key, routes), count: routes.length}))
      .sort((a, b) => a.label.localeCompare(b.label));
  }
}

/** `ApiOwner` member names in the group, eg `REPLAY / FLAG` for a shared team slug. */
function groupLabel(key: string, routes: Route[]): string {
  if (key === NO_ENDPOINT_GROUP) {
    return key;
  }
  const counts = new Map<string, number>();
  for (const route of routes) {
    counts.set(route.owner.team, (counts.get(route.owner.team) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([team]) => team).join(' / ');
}
