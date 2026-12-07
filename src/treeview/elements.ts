import * as vscode from 'vscode';
import {API_PREFIX, type Route} from '../routes/analyze';
import type {MethodInfo} from '../routes/endpoints';
import type {PathNode} from '../routes/pathTree';

export type TreeElement =
  | {kind: 'root'; root: vscode.Uri; label: string; children: TreeElement[]; count: number}
  | {kind: 'segment'; root: vscode.Uri; node: PathNode; expand: boolean; filter: string}
  | {kind: 'owner'; root: vscode.Uri; key: string; label: string; routes: Route[]; expand: boolean; filter: string}
  | {kind: 'route'; root: vscode.Uri; route: Route; showFullPath: boolean}
  | {kind: 'method'; root: vscode.Uri; route: Route; method: MethodInfo};

export function methodElements(root: vscode.Uri, route: Route): TreeElement[] {
  return (route.endpoint?.methods ?? []).map(method => ({kind: 'method', root, route, method}));
}

export function openAt(root: vscode.Uri, relPath: string, line: number): vscode.Command {
  return {
    title: 'Open',
    command: 'vscode.open',
    arguments: [vscode.Uri.joinPath(root, relPath), {selection: new vscode.Range(line, 0, line, 0)} satisfies vscode.TextDocumentShowOptions],
  };
}

function ownerText(route: Route): string {
  const {owner} = route;
  switch (owner.source) {
    case 'class':
      return owner.team;
    case 'inherited':
      return `${owner.team} (from ${owner.via})`;
    case 'codeowners':
      return `${owner.team} (CODEOWNERS ${owner.via})`;
    default:
      return 'no owner';
  }
}

function routeTooltip(route: Route): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**${route.path}**\n\n`);
  if (route.endpoint) {
    md.appendMarkdown(`Endpoint: \`${route.endpoint.className}\`\n\n`);
    md.appendMarkdown(`Owner: ${ownerText(route)}\n\n`);
    md.appendMarkdown(`Methods: ${route.endpoint.methods.map(m => m.method).join(', ') || 'none found'}\n\n`);
  } else {
    md.appendMarkdown(`$(warning) ${route.problem}\n\n`);
  }
  if (route.name) {
    md.appendMarkdown(`URL name: \`${route.name}\`\n\n`);
  }
  md.appendMarkdown(`Pattern: ${route.pattern.path}:${route.pattern.line + 1}`);
  md.supportThemeIcons = true;
  return md;
}

function routeDescription(route: Route): string {
  if (!route.endpoint) {
    return route.viewName ? `${route.viewName} (not found)` : 'no endpoint';
  }
  const source = route.owner.source === 'codeowners' ? ' · CODEOWNERS' : route.owner.source === 'none' ? ' · no owner' : '';
  return route.endpoint.className + source;
}

export function toTreeItem(element: TreeElement): vscode.TreeItem {
  switch (element.kind) {
    case 'root': {
      const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded);
      item.description = `${element.count} routes`;
      item.iconPath = new vscode.ThemeIcon('repo');
      item.resourceUri = element.root;
      return item;
    }
    case 'segment': {
      const {node} = element;
      const hasChildren = node.children.length > 0 || node.routes.some(r => r.endpoint?.methods.length) || node.routes.length > 1;
      const state = !hasChildren
        ? vscode.TreeItemCollapsibleState.None
        : element.expand
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed;
      const item = new vscode.TreeItem(`${node.segment}/`, state);
      // The tree remembers expansion per id; a new id per filter lets matches open.
      item.id = `segment:${element.filter}:${element.root.toString()}:${node.path}`;
      if (node.routes.length === 1) {
        const [route] = node.routes;
        item.description = routeDescription(route);
        item.tooltip = routeTooltip(route);
        item.contextValue = 'route';
        item.iconPath = new vscode.ThemeIcon(route.endpoint ? 'symbol-class' : 'warning');
      } else if (node.routes.length > 1) {
        item.description = `${node.routes.length} routes`;
        item.iconPath = new vscode.ThemeIcon('symbol-class');
      } else {
        item.iconPath = new vscode.ThemeIcon('folder');
      }
      return item;
    }
    case 'owner': {
      const item = new vscode.TreeItem(
        element.label,
        element.expand ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
      );
      item.id = `owner:${element.filter}:${element.root.toString()}:${element.key}`;
      const slug = element.key !== element.label ? ` · ${element.key}` : '';
      item.description = `${element.routes.length}${slug}`;
      item.iconPath = new vscode.ThemeIcon(element.routes.some(r => !r.endpoint) ? 'warning' : 'organization');
      return item;
    }
    case 'route': {
      const {route} = element;
      // Every path shares the API prefix, so it only costs width here.
      const label = element.showFullPath
        ? '/' + route.path.slice(API_PREFIX.length)
        : route.path.split('/').filter(Boolean).pop() ?? route.path;
      const item = new vscode.TreeItem(
        label,
        route.endpoint?.methods.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      );
      item.description = routeDescription(route);
      item.tooltip = routeTooltip(route);
      item.contextValue = 'route';
      item.iconPath = new vscode.ThemeIcon(route.endpoint ? 'symbol-class' : 'warning');
      if (!route.endpoint) {
        item.command = openAt(element.root, route.pattern.path, route.pattern.line);
      }
      return item;
    }
    case 'method': {
      const {method, route} = element;
      const item = new vscode.TreeItem(method.method, vscode.TreeItemCollapsibleState.None);
      const via = method.definedBy !== route.endpoint?.className ? ` (${method.definedBy})` : '';
      const status = method.publishStatus ? ` · ${method.publishStatus.toLowerCase()}` : '';
      item.description = `${method.method.toLowerCase()}()${via}${status}`;
      item.tooltip = `${method.definedBy}.${method.method.toLowerCase()} — ${method.path}:${method.line + 1}`;
      item.iconPath = new vscode.ThemeIcon('symbol-method');
      item.command = openAt(element.root, method.path, method.line);
      return item;
    }
  }
}
