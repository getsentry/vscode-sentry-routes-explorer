import * as vscode from 'vscode';
import type {Analysis, Route} from '../routes/analyze';
import {matchesFilter, NO_ENDPOINT_GROUP, ownerGroupKey} from '../routes/filter';
import {buildPathTree, countRoutes, type PathNode} from '../routes/pathTree';
import type {PageAnalysis, PageRoute} from '../pageRoutes/analyzePages';
import {isListed, matchesPageFilter, primaryRoute} from '../pageRoutes/filter';
import type {AnalysisSource} from '../stores/analysisStore';
import type FilterStore from '../stores/filterStore';
import {methodElements, toTreeItem, type TreeElement} from '../treeview/elements';
import {getDisambiguatedLabel} from '../utils/getDisambiguatedLabel';

/** Expanding every match is only helpful while the result stays small. */
const AUTO_EXPAND_LIMIT = 60;

abstract class AnalysisTreeProvider<A, T> implements vscode.TreeDataProvider<TreeElement> {
  private emitter = new vscode.EventEmitter<TreeElement | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** Set after each load so the view can show match counts. */
  lastCounts = {shown: 0, total: 0};
  private countsEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCounts = this.countsEmitter.event;

  constructor(
    protected store: AnalysisSource<A>,
    protected filter: FilterStore,
  ) {
    store.onDidChange(() => this.emitter.fire());
    filter.onDidChange(() => this.emitter.fire());
  }

  protected abstract itemsOf(analysis: A): T[];
  protected abstract matches(item: T, filter: string): boolean;
  protected abstract topLevel(root: vscode.Uri, items: T[], expand: boolean): TreeElement[];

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
      const all = this.itemsOf(analysis);
      const items = all.filter(item => this.matches(item, this.filter.text));
      shown += items.length;
      total += all.length;
      return {root, items};
    });
    this.lastCounts = {shown, total};
    this.countsEmitter.fire();
    const expand = this.filter.text.length > 0 && shown <= AUTO_EXPAND_LIMIT;
    if (perRoot.length === 1) {
      return this.topLevel(perRoot[0].root, perRoot[0].items, expand);
    }
    const uris = perRoot.map(r => r.root);
    return perRoot.map(({root, items}) => ({
      kind: 'root',
      root,
      label: getDisambiguatedLabel(root, uris),
      children: this.topLevel(root, items, expand),
      count: items.length,
    }));
  }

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

abstract class EndpointTreeProvider extends AnalysisTreeProvider<Analysis, Route> {
  protected itemsOf(analysis: Analysis): Route[] {
    return analysis.routes;
  }

  protected matches(route: Route, filter: string): boolean {
    return matchesFilter(route, filter);
  }
}

export class EndpointsTreeProvider extends EndpointTreeProvider {
  protected topLevel(root: vscode.Uri, routes: Route[], expand: boolean): TreeElement[] {
    let node = buildPathTree(routes);
    // Every endpoint starts with `/api/0/`; skip straight to the interesting part.
    while (node.routes.length === 0 && node.children.length === 1 && countRoutes(node) > 0 && ['', 'api', '0'].includes(node.children[0].segment)) {
      node = node.children[0];
    }
    return [
      ...node.routes.map((route): TreeElement => ({kind: 'route', root, route, labelStyle: 'api'})),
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
        : node.routes.map(route => ({kind: 'route', root, route, labelStyle: 'leaf'}));
    return [...own, ...node.children.map((child): TreeElement => ({kind: 'segment', root, node: child, expand, filter}))];
  }
}

export class EndpointsByNameProvider extends EndpointTreeProvider {
  protected topLevel(root: vscode.Uri, routes: Route[]): TreeElement[] {
    return routes.toSorted((a, b) => a.path.localeCompare(b.path)).map(route => ({kind: 'route', root, route, labelStyle: 'full'}));
  }
}

export class EndpointsByOwnerProvider extends EndpointTreeProvider {
  protected topLevel(root: vscode.Uri, routes: Route[], expand: boolean): TreeElement[] {
    return [...groupByOwner(routes)]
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
      return element.routes.map(route => ({kind: 'route', root: element.root, route, labelStyle: 'api'}));
    }
    return super.childrenOf(element);
  }

  /** Owner names with endpoint counts, for the quick pick. */
  async ownerChoices(): Promise<Array<{key: string; label: string; count: number}>> {
    const analyses = await this.store.getAnalyses();
    return [...groupByOwner(analyses.flatMap(a => a.analysis.routes))]
      .map(([key, routes]) => ({key, label: groupLabel(key, routes), count: routes.length}))
      .sort((a, b) => a.label.localeCompare(b.label));
  }
}

function groupByOwner(routes: Route[]): Map<string, Route[]> {
  const groups = new Map<string, Route[]>();
  for (const route of routes) {
    const key = ownerGroupKey(route);
    groups.set(key, [...(groups.get(key) ?? []), route]);
  }
  return groups;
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

abstract class PageTreeProvider extends AnalysisTreeProvider<PageAnalysis, PageRoute> {
  protected itemsOf(analysis: PageAnalysis): PageRoute[] {
    return analysis.routes.filter(isListed);
  }

  protected matches(route: PageRoute, filter: string): boolean {
    return matchesPageFilter(route, filter);
  }
}

export class PageRoutesTreeProvider extends PageTreeProvider {
  protected topLevel(root: vscode.Uri, routes: PageRoute[], expand: boolean): TreeElement[] {
    return this.nodeChildren(root, buildPathTree(routes), expand, this.filter.text);
  }

  protected childrenOf(element: TreeElement): TreeElement[] {
    if (element.kind !== 'pageSegment') {
      return super.childrenOf(element);
    }
    return this.nodeChildren(element.root, element.node, element.expand, element.filter);
  }

  /** The node's other routes, eg an index page under a layout, then its child segments. */
  private nodeChildren(root: vscode.Uri, node: PathNode<PageRoute>, expand: boolean, filter: string): TreeElement[] {
    const isRoot = node.segment === '' && node.path === '/';
    const primary = isRoot ? undefined : primaryRoute(node.routes);
    const own = node.routes.filter(route => route !== primary);
    return [
      ...own.map((route): TreeElement => ({kind: 'page', root, route, labelStyle: isRoot ? 'full' : 'leaf'})),
      ...node.children.map((child): TreeElement => ({kind: 'pageSegment', root, node: child, expand, filter})),
    ];
  }
}

export class PageRoutesByNameProvider extends PageTreeProvider {
  protected itemsOf(analysis: PageAnalysis): PageRoute[] {
    // Path-only groups would repeat the pages under them in a flat list.
    return super.itemsOf(analysis).filter(route => route.kind !== 'group');
  }

  protected topLevel(root: vscode.Uri, routes: PageRoute[]): TreeElement[] {
    return routes
      .toSorted((a, b) => a.path.localeCompare(b.path) || Number(b.index) - Number(a.index))
      .map(route => ({kind: 'page', root, route, labelStyle: 'full'}));
  }
}
