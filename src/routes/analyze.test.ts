import * as assert from '../test-utils/assert';
import {loaderFor, py} from '../test-utils/fixtures';
import {analyze} from './analyze';
import {CodeOwners} from './codeowners';
import {matchesFilter, ownerGroupKey} from './filter';

const FILES: Record<string, string> = {
  '.github/CODEOWNERS': py`
    # Comments are ignored
    /src/sentry/api/                     @getsentry/app-backend
    /src/sentry/api/endpoints/relay/     @getsentry/ingest
    *.md                                 @getsentry/docs
  `,
  'src/sentry/api/api_owners.py': py`
    from enum import Enum

    class ApiOwner(Enum):
        COMMUNITY = "app-backend"
        FLAG = "replay"
        REPLAY = "replay"
        UNOWNED = "unowned"
  `,
  'src/sentry/api/base.py': py`
    class Endpoint(APIView):
        owner = ApiOwner.UNOWNED
  `,
  'src/sentry/api/urls.py': py`
    from django.urls import re_path
    from sentry.api.base import Endpoint
    from sentry.api.endpoints.relay.register import RelayRegisterEndpoint
    from sentry.api.endpoints.prompts import PromptsEndpoint
    from sentry.replays.endpoints import ReplayEndpoint
    from sentry.flags.endpoints import FlagEndpoint
    from sentry.gone import GoneEndpoint

    urlpatterns = [
        re_path(r"^relays/register/$", RelayRegisterEndpoint.as_view()),
        re_path(r"^prompts/$", PromptsEndpoint.as_view(), name="prompts"),
        re_path(r"^replays/$", ReplayEndpoint.as_view()),
        re_path(r"^flags/$", FlagEndpoint.as_view()),
        re_path(r"^gone/$", GoneEndpoint.as_view()),
    ]
  `,
  'src/sentry/api/endpoints/relay/register.py': py`
    from sentry.api.base import Endpoint
    class RelayRegisterEndpoint(Endpoint):
        def post(self, request):
            pass
  `,
  'src/sentry/api/endpoints/prompts.py': py`
    from sentry.api.base import Endpoint
    class PromptsEndpoint(Endpoint):
        def get(self, request):
            pass
  `,
  'src/sentry/replays/endpoints.py': py`
    class ReplayEndpoint(Endpoint):
        owner = ApiOwner.REPLAY
  `,
  'src/sentry/flags/endpoints.py': py`
    class FlagEndpoint(Endpoint):
        owner = ApiOwner.FLAG
  `,
};

async function run() {
  const loader = loaderFor(FILES);
  return analyze(loader, async path => FILES[path]);
}

suite('analyze', () => {
  test('uses CODEOWNERS only when no class sets an owner, mapped to the ApiOwner member', async () => {
    const {routes} = await run();
    const byPath = new Map(routes.map(r => [r.path, r]));
    assert.deepStrictEqual(byPath.get('/api/0/relays/register/')?.owner, {
      team: '@getsentry/ingest',
      slug: undefined,
      source: 'codeowners',
      via: '@getsentry/ingest',
    });
    assert.deepStrictEqual(byPath.get('/api/0/prompts/')?.owner, {
      team: 'COMMUNITY',
      slug: 'app-backend',
      source: 'codeowners',
      via: '@getsentry/app-backend',
    });
    assert.deepStrictEqual(byPath.get('/api/0/replays/')?.owner, {team: 'REPLAY', slug: 'replay', source: 'class', via: 'ReplayEndpoint'});
  });

  test('records routes whose endpoint class cannot be found', async () => {
    const {routes} = await run();
    const gone = routes.find(r => r.path === '/api/0/gone/');
    assert.strictEqual(gone?.endpoint, undefined);
    assert.strictEqual(gone?.viewName, 'GoneEndpoint');
    assert.ok(gone?.problem?.includes('sentry.gone'));
  });

  test('groups ApiOwner aliases that share a team together', async () => {
    const {routes} = await run();
    const keys = new Set(routes.filter(r => r.path.includes('replays') || r.path.includes('flags')).map(ownerGroupKey));
    assert.deepStrictEqual([...keys], ['replay']);
  });

  test('filters by words and by owner:', async () => {
    const {routes} = await run();
    const matching = (filter: string) => routes.filter(r => matchesFilter(r, filter)).map(r => r.path);
    assert.deepStrictEqual(matching('prompts'), ['/api/0/prompts/']);
    assert.deepStrictEqual(matching('owner:FLAG'), ['/api/0/flags/']);
    assert.deepStrictEqual(matching('owner:replay'), ['/api/0/replays/', '/api/0/flags/']);
    assert.deepStrictEqual(matching('owner:noendpoint'), ['/api/0/gone/']);
    assert.deepStrictEqual(matching('api REPLAYENDPOINT'), ['/api/0/replays/']);
  });
});

suite('CodeOwners', () => {
  const owners = new CodeOwners(FILES['.github/CODEOWNERS']);

  test('the last matching rule wins', () => {
    assert.deepStrictEqual(owners.ownersOf('src/sentry/api/endpoints/relay/register.py'), ['@getsentry/ingest']);
    assert.deepStrictEqual(owners.ownersOf('src/sentry/api/endpoints/prompts.py'), ['@getsentry/app-backend']);
  });

  test('unanchored patterns match at any depth', () => {
    assert.deepStrictEqual(owners.ownersOf('src/sentry/README.md'), ['@getsentry/docs']);
  });

  test('anchored patterns do not match elsewhere', () => {
    assert.deepStrictEqual(owners.ownersOf('tests/src/sentry/api/foo.py'), []);
  });
});
