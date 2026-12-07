import type {Route} from './analyze';
import {pathSegments} from './routePath';

export interface PathNode {
  segment: string;
  /** The path up to and including this segment, eg `/api/0/organizations/`. */
  path: string;
  children: PathNode[];
  /** Routes whose full path ends at this node. */
  routes: Route[];
}

/** Nests routes by path segment; a node can be both a route and a parent. */
export function buildPathTree(routes: Route[]): PathNode {
  const root: PathNode = {segment: '', path: '/', children: [], routes: []};
  const index = new Map<PathNode, Map<string, PathNode>>();
  for (const route of routes) {
    let node = root;
    for (const segment of pathSegments(route.path)) {
      let children = index.get(node);
      if (!children) {
        children = new Map();
        index.set(node, children);
      }
      let child = children.get(segment);
      if (!child) {
        child = {segment, path: `${node.path}${segment}/`, children: [], routes: []};
        children.set(segment, child);
        node.children.push(child);
      }
      node = child;
    }
    node.routes.push(route);
  }
  sortTree(root);
  return root;
}

function sortTree(node: PathNode): void {
  // Literal segments first, then `{param}` segments, so fixed paths are easy to scan.
  node.children.sort((a, b) => {
    const aParam = a.segment.startsWith('{') || a.segment.startsWith('(');
    const bParam = b.segment.startsWith('{') || b.segment.startsWith('(');
    return aParam === bParam ? a.segment.localeCompare(b.segment) : aParam ? 1 : -1;
  });
  node.children.forEach(sortTree);
}

export function countRoutes(node: PathNode): number {
  return node.routes.length + node.children.reduce((sum, child) => sum + countRoutes(child), 0);
}
