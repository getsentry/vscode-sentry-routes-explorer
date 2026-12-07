import * as assert from '../test-utils/assert';
import type {Route} from './analyze';
import {buildPathTree, countRoutes} from './pathTree';
import {pathSegments, prettyPiece} from './routePath';

suite('prettyPiece', () => {
  test('replaces named groups with {name}, even with nested parens', () => {
    assert.strictEqual(
      prettyPiece({route: '^(?P<issue_id>[^/]+)/events/(?P<event_id>(?:latest|\\d+|[A-Fa-f0-9-]{32,36}))/$', syntax: 'regex'}),
      '{issue_id}/events/{event_id}/',
    );
  });

  test('keeps alternation groups readable', () => {
    assert.strictEqual(prettyPiece({route: '^(?:issues|groups)/', syntax: 'regex'}), '(issues|groups)/');
  });

  test('drops anchors, escapes and an optional trailing slash', () => {
    assert.strictEqual(prettyPiece({route: '^relay\\.json/?$', syntax: 'regex'}), 'relay.json/');
  });

  test('converts path() converters', () => {
    assert.strictEqual(prettyPiece({route: '<uuid:workflow_run_id>/writer/', syntax: 'path'}), '{workflow_run_id}/writer/');
    assert.strictEqual(prettyPiece({route: '<slug>/', syntax: 'path'}), '{slug}/');
  });
});

suite('pathSegments', () => {
  test('splits on slashes outside groups', () => {
    assert.deepStrictEqual(pathSegments('/api/0/(a/b|c)/{x}/y'), ['api', '0', '(a/b|c)', '{x}', 'y']);
  });
});

function route(path: string): Route {
  return {path, pattern: {path: 'urls.py', line: 0}, owner: {team: 'UNOWNED', source: 'none'}};
}

suite('buildPathTree', () => {
  test('nests by segment and keeps routes on inner nodes', () => {
    const tree = buildPathTree([
      route('/api/0/organizations/{org}/'),
      route('/api/0/organizations/{org}/releases/'),
      route('/api/0/organizations/'),
      route('/api/0/organizations/{org}/alerts/'),
    ]);
    const api = tree.children[0];
    assert.strictEqual(api.segment, 'api');
    const organizations = api.children[0].children[0];
    assert.strictEqual(organizations.path, '/api/0/organizations/');
    assert.strictEqual(organizations.routes.length, 1);
    const org = organizations.children[0];
    assert.strictEqual(org.segment, '{org}');
    assert.strictEqual(org.routes.length, 1);
    assert.deepStrictEqual(org.children.map(c => c.segment), ['alerts', 'releases']);
    assert.strictEqual(countRoutes(tree), 4);
  });

  test('sorts literal segments before parameters', () => {
    const tree = buildPathTree([route('/{id}/'), route('/b/'), route('/a/')]);
    assert.deepStrictEqual(tree.children.map(c => c.segment), ['a', 'b', '{id}']);
  });
});
