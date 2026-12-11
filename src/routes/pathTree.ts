import type {Route} from './analyze';
import {pathSegments} from './routePath';

export interface PathNode<T extends {path: string} = Route> {
  segment: string;
  /** The path up to and including this segment, eg `/api/0/organizations/`. */
  path: string;
  children: Array<PathNode<T>>;
  /** Routes whose full path ends at this node. */
  routes: T[];
}

/** Nests routes by path segment; a node can be both a route and a parent. */
export function buildPathTree<T extends {path: string}>(routes: T[]): PathNode<T> {
  const root: PathNode<T> = {segment: '', path: '/', children: [], routes: []};
  const index = new Map<PathNode<T>, Map<string, PathNode<T>>>();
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

function sortTree<T extends {path: string}>(node: PathNode<T>): void {
  // Literal segments first, then parameters (`{param}`, `:param`, `*`), so fixed paths are easy to scan.
  node.children.sort((a, b) => {
    const aParam = isParam(a.segment);
    const bParam = isParam(b.segment);
    return aParam === bParam ? a.segment.localeCompare(b.segment) : aParam ? 1 : -1;
  });
  node.children.forEach(sortTree);
}

function isParam(segment: string): boolean {
  return /^[{(:*]/.test(segment);
}

export function countRoutes<T extends {path: string}>(node: PathNode<T>): number {
  return node.routes.length + node.children.reduce((sum, child) => sum + countRoutes(child), 0);
}
