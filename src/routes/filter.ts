import type {Owner, Route} from './analyze';

export const NO_ENDPOINT_GROUP = 'No endpoint';

/** The By Owner group a route belongs to. `ApiOwner` aliases share a group. */
export function ownerGroupKey(route: Route): string {
  if (!route.endpoint) {
    return NO_ENDPOINT_GROUP;
  }
  return ownerKey(route.owner);
}

function ownerKey(owner: Owner): string {
  return owner.slug ?? owner.team;
}

/**
 * Space-separated terms that must all match, case-insensitively, against the
 * path, endpoint class, URL name and owner. `owner:<name>` matches only the
 * owner, by `ApiOwner` member or team slug.
 */
export function matchesFilter(route: Route, filter: string): boolean {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    return true;
  }
  // Whitespace is dropped so `owner:` can name the `No endpoint` group as one term.
  const owners = [route.owner.team, route.owner.slug ?? '', ownerGroupKey(route)].map(o => o.toLowerCase().replace(/\s+/g, ''));
  const haystack = [route.path, route.viewName ?? '', route.name ?? '', ...owners].join(' ').toLowerCase();
  return terms.every(term => {
    if (term.startsWith('owner:')) {
      const wanted = term.slice('owner:'.length);
      return owners.includes(wanted);
    }
    return haystack.includes(term);
  });
}
