import type {PageRoute} from './analyzePages';

/** Routes the views list: pathless layout wrappers only repeat their parent's path. */
export function isListed(route: PageRoute): boolean {
  return route.kind !== 'layout';
}

/**
 * Space-separated terms that must all match, case-insensitively, against the
 * path (in both forms), component, route name, redirect target and kind, so
 * `redirect` lists the redirects.
 */
export function matchesPageFilter(route: PageRoute, filter: string): boolean {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    return true;
  }
  const haystack = [route.path, route.customerDomainPath, route.component?.label, route.name, route.redirectTo, route.kind, route.app]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return terms.every(term => haystack.includes(term));
}

const KIND_ORDER = ['page', 'redirect', 'group', 'layout'];

/** The route a tree node stands for when several end at the same path. */
export function primaryRoute(routes: PageRoute[]): PageRoute | undefined {
  return routes.toSorted((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || Number(a.index) - Number(b.index))[0];
}
