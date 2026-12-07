import * as assert from '../test-utils/assert';
import {loaderFor, py} from '../test-utils/fixtures';
import {UrlEvaluator} from './evaluateUrls';
import {prettyPath} from './routePath';

const FILES: Record<string, string> = {
  'src/sentry/api/urls.py': py`
    from django.conf.urls import include
    from django.urls import path, re_path

    from sentry.api.endpoints.index import IndexEndpoint
    from sentry.auth_v2.urls import AUTH_V2_URLS
    from sentry.workflow_engine.endpoints import urls as workflow_urls
    from sentry.issues.endpoints import GroupDetailsEndpoint, GroupNotesEndpoint


    def create_group_urls(name_prefix: str, is_legacy_path: bool = False):
        shared = [
            re_path(
                r"^(?P<issue_id>[^/]+)/$",
                GroupDetailsEndpoint.as_view(),
                name=f"{name_prefix}-group-details",
            ),
        ]
        org_scoped_only = [
            re_path(r"^(?P<issue_id>[^/]+)/notes/$", GroupNotesEndpoint.as_view()),
        ]
        if is_legacy_path:
            return shared
        return shared + org_scoped_only


    ORGANIZATION_URLS = [
        re_path(
            r"^(?P<organization_id_or_slug>[^/]+)/issues/",
            include(create_group_urls("sentry-api-0-organization")),
        ),
        re_path(
            r"^(?P<organization_id_or_slug>[^/]+)/profiling/",
            include([path("<uuid:profile_id>/", IndexEndpoint.as_view(), name="profile")]),
        ),
        *workflow_urls.organization_urlpatterns,
    ]

    urlpatterns = [
        re_path(r"^$", IndexEndpoint.as_view(), name="sentry-api-index"),
        re_path(r"^(?:issues|groups)/", include(create_group_urls("sentry-api-0", is_legacy_path=True))),
        re_path(r"^organizations/", include(ORGANIZATION_URLS)),
        re_path(r"^auth-v2/", include(AUTH_V2_URLS)),
        re_path(r"^plugins/", include("sentry.plugins.urls")),
        re_path(r"^broken/$", some_function_view),
    ]
  `,
  'src/sentry/auth_v2/urls.py': py`
    from django.urls import re_path
    from sentry.auth_v2.endpoints.csrf import CsrfTokenEndpoint

    AUTH_V2_URLS = [
        re_path(r"^csrf/$", CsrfTokenEndpoint.as_view(), name="csrf"),
    ]
  `,
  'src/sentry/workflow_engine/endpoints/urls.py': py`
    from django.urls import re_path
    from .organization_workflow_index import OrganizationWorkflowIndexEndpoint

    organization_urlpatterns = [
        re_path(
            r"^(?P<organization_id_or_slug>[^/]+)/workflows/$",
            OrganizationWorkflowIndexEndpoint.as_view(),
        ),
    ]
  `,
  'src/sentry/workflow_engine/endpoints/__init__.py': '',
  'src/sentry/plugins/urls.py': py`
    from django.urls import re_path
    from sentry.plugins.endpoints import PluginEndpoint

    urlpatterns = [re_path(r"^(?P<plugin>\w+)/$", PluginEndpoint.as_view())]
  `,
  // Imports a URL module but defines no patterns, so it is not counted as one.
  'src/sentry/unused/urls.py': py`
    from django.urls import re_path
    urlpatterns = []
  `,
};

suite('UrlEvaluator', () => {
  test('follows includes of lists, functions, imported names, spreads and module strings', async () => {
    const tree = await new UrlEvaluator(loaderFor(FILES)).evaluate('sentry.api.urls');
    const paths = tree.routes.map(route => prettyPath('/api/0/', route.pieces));
    assert.deepStrictEqual(paths, [
      '/api/0/',
      '/api/0/(issues|groups)/{issue_id}/',
      '/api/0/organizations/{organization_id_or_slug}/issues/{issue_id}/',
      '/api/0/organizations/{organization_id_or_slug}/issues/{issue_id}/notes/',
      '/api/0/organizations/{organization_id_or_slug}/profiling/{profile_id}/',
      '/api/0/organizations/{organization_id_or_slug}/workflows/',
      '/api/0/auth-v2/csrf/',
      '/api/0/plugins/{plugin}/',
      '/api/0/broken/',
    ]);
  });

  test('lists every module that defines patterns, and no others', async () => {
    const tree = await new UrlEvaluator(loaderFor(FILES)).evaluate('sentry.api.urls');
    assert.deepStrictEqual(tree.urlModules, [
      'sentry.api.urls',
      'sentry.auth_v2.urls',
      'sentry.plugins.urls',
      'sentry.workflow_engine.endpoints.urls',
    ]);
  });

  test('records the view class and the module it was imported from', async () => {
    const tree = await new UrlEvaluator(loaderFor(FILES)).evaluate('sentry.api.urls');
    const byPath = new Map(tree.routes.map(route => [prettyPath('/', route.pieces), route]));
    assert.deepStrictEqual(byPath.get('/auth-v2/csrf/')?.view, {className: 'CsrfTokenEndpoint', module: 'sentry.auth_v2.endpoints.csrf'});
    assert.deepStrictEqual(byPath.get('/organizations/{organization_id_or_slug}/workflows/')?.view, {
      className: 'OrganizationWorkflowIndexEndpoint',
      module: 'sentry.workflow_engine.endpoints.organization_workflow_index',
    });
  });

  test('evaluates f-string names with the function arguments', async () => {
    const tree = await new UrlEvaluator(loaderFor(FILES)).evaluate('sentry.api.urls');
    const names = tree.routes.map(route => route.name).filter(Boolean);
    assert.deepStrictEqual(names, [
      'sentry-api-index',
      'sentry-api-0-group-details',
      'sentry-api-0-organization-group-details',
      'profile',
      'csrf',
    ]);
  });

  test('keeps a route whose view is not a class, with the reason', async () => {
    const tree = await new UrlEvaluator(loaderFor(FILES)).evaluate('sentry.api.urls');
    const broken = tree.routes.find(route => route.pieces.some(p => p.route === '^broken/$'));
    assert.strictEqual(broken?.view, undefined);
    assert.ok(broken?.viewProblem?.includes('some_function_view'));
    assert.strictEqual(broken?.location.path, 'src/sentry/api/urls.py');
  });

  test('reports an include it cannot resolve', async () => {
    const tree = await new UrlEvaluator(
      loaderFor({
        'src/sentry/api/urls.py': py`
          from django.urls import include, re_path
          from sentry.missing import MISSING_URLS
          urlpatterns = [re_path(r"^gone/", include(MISSING_URLS))]
        `,
      }),
    ).evaluate('sentry.api.urls');
    assert.strictEqual(tree.routes.length, 0);
    assert.strictEqual(tree.problems.length, 1);
    assert.ok(tree.problems[0].message.includes('sentry.missing'));
  });
});
