import type {PageRoute} from './analyzePages';

/** The `routes` of the JSON that sentry's `generateRouteMap.spec.tsx` writes. */
export interface RouteMapRecord {
  url: string;
  component: string;
}

/** sentry's `normalizeUrl(url, {forceCustomerDomain: true})`, which the route map dedupes on. */
const NORMALIZE_PATTERNS: Array<[RegExp, string]> = [
  [/\/organizations\/(?!new\/)[^/]+\/(.*)/, '/$1'],
  [/\/settings\/(?!account\/|billing\/|projects\/|teams\/|stats\/|seer\/)[^/]+\/?$/, '/settings/organization/'],
  [/^\/?settings\/(?!account\/|billing\/|projects\/|teams\/|stats\/|seer\/)[^/]+\/(.*)/, '/settings/$1'],
  [/^\/?join-request\/[^/]+\/?.*/, '/join-request/'],
  [/^\/?onboarding\/(?!setup-docs|select-platform|welcome)[^/]+\/(.*)/, '/onboarding/$1'],
  [/^\/?(?!settings)[^/]+\/([^/]+)\/getting-started\/(.*)/, '/getting-started/$1/$2'],
  [/^\/?accept-terms\/[^/]*\/?$/, '/accept-terms/'],
  [/^\/?checkout\/[^/]+\/(.*)/, '/checkout/$1'],
];

function customerDomainForm(url: string): string {
  for (const [pattern, replacement] of NORMALIZE_PATTERNS) {
    const replaced = url.replace(pattern, replacement);
    if (replaced !== url) {
      return replaced;
    }
  }
  return url;
}

/**
 * The route map's records for these routes: one per rendered, non-redirect
 * route, deduplicated on the customer-domain URL with the slug URL preferred.
 * Only the `sentry` app is included, as the route map does not cover gsAdmin.
 */
export function toRouteMapRecords(routes: PageRoute[]): RouteMapRecord[] {
  const candidates: Array<{url: string; component: string; slug: boolean}> = [];
  for (const route of routes) {
    if (route.app !== 'sentry' || !route.component || (route.kind !== 'page' && route.kind !== 'layout')) {
      continue;
    }
    const component = route.component.lazy ? route.component.specifier! : route.component.label;
    candidates.push({url: route.path, component, slug: !route.customerDomainOnly});
    if (route.customerDomainPath) {
      candidates.push({url: route.customerDomainPath, component, slug: false});
    }
  }
  const byKey = new Map<string, RouteMapRecord>();
  for (const candidate of [...candidates.filter(c => c.slug), ...candidates.filter(c => !c.slug)]) {
    const key = `${customerDomainForm(candidate.url)} ${candidate.component}`;
    if (!byKey.has(key)) {
      byKey.set(key, {url: candidate.url, component: candidate.component});
    }
  }
  return [...byKey.values()];
}

export function compareRouteMap(routes: PageRoute[], expected: RouteMapRecord[]) {
  const key = (r: RouteMapRecord) => `${r.url} ${r.component}`;
  const ours = new Set(toRouteMapRecords(routes).map(key));
  const theirs = new Set(expected.map(key));
  return {
    ours: ours.size,
    theirs: theirs.size,
    missing: [...theirs].filter(k => !ours.has(k)).sort(),
    extra: [...ours].filter(k => !theirs.has(k)).sort(),
  };
}
