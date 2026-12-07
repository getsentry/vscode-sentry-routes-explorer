import * as assert from '../test-utils/assert';
import {loaderFor, py} from '../test-utils/fixtures';
import {EndpointResolver} from './endpoints';

const FILES: Record<string, string> = {
  'src/sentry/api/base.py': py`
    from rest_framework.views import APIView
    from sentry.api.api_owners import ApiOwner

    class Endpoint(APIView):
        owner: ApiOwner = ApiOwner.UNOWNED
        publish_status = {}
  `,
  'src/sentry/api/bases/project.py': py`
    from sentry.api.base import Endpoint

    class ProjectEndpoint(Endpoint):
        def convert_args(self, request):
            pass
  `,
  'src/sentry/monitors/endpoints/base.py': py`
    from sentry.api.bases.project import ProjectEndpoint
    from sentry.api.api_owners import ApiOwner

    class MonitorEndpoint(ProjectEndpoint):
        owner = ApiOwner.CRONS

    class MonitorDetailsMixin:
        def get(self, request, monitor):
            pass

        def delete(self, request, monitor):
            pass
  `,
  'src/sentry/monitors/endpoints/details.py': py`
    from sentry.api.api_owners import ApiOwner
    from sentry.api.api_publish_status import ApiPublishStatus
    from .base import MonitorDetailsMixin, MonitorEndpoint

    @cell_silo_endpoint
    class MonitorDetailsEndpoint(MonitorEndpoint, MonitorDetailsMixin):
        publish_status = {
            "GET": ApiPublishStatus.PUBLIC,
            "PUT": ApiPublishStatus.EXPERIMENTAL,
        }

        @extend_schema(
            operation_id="Update a Monitor",
            responses={200: MonitorSerializer},
        )
        def put(self, request, monitor):
            """Docstring that mentions def post(self) should not count."""
            pass
  `,
  'src/sentry/monitors/endpoints/__init__.py': py`
    from .details import MonitorDetailsEndpoint

    __all__ = ("MonitorDetailsEndpoint",)
  `,
  'src/sentry/core/endpoints/team.py': py`
    from sentry.api import base
    from sentry.api.api_publish_status import ApiPublishStatus

    class TeamEndpoint(base.Endpoint):
        publish_status = dict.fromkeys(("GET", "POST"), ApiPublishStatus.PRIVATE)

        async def get(self, request):
            pass

        def post(self, request):
            pass
  `,
  'src/sentry/api/__init__.py': '',
};

suite('EndpointResolver', () => {
  test('reads methods from the class and its mixins, with the defining class and line', async () => {
    const endpoint = await new EndpointResolver(loaderFor(FILES)).resolve('MonitorDetailsEndpoint', 'sentry.monitors.endpoints.details');
    assert.ok(endpoint);
    assert.deepStrictEqual(
      endpoint.methods.map(m => [m.method, m.definedBy, m.path, m.line, m.publishStatus]),
      [
        ['GET', 'MonitorDetailsMixin', 'src/sentry/monitors/endpoints/base.py', 7, 'PUBLIC'],
        ['PUT', 'MonitorDetailsEndpoint', 'src/sentry/monitors/endpoints/details.py', 15, 'EXPERIMENTAL'],
        ['DELETE', 'MonitorDetailsMixin', 'src/sentry/monitors/endpoints/base.py', 10, undefined],
      ],
    );
    assert.strictEqual(endpoint.line, 5);
  });

  test('takes the owner from a base class', async () => {
    const endpoint = await new EndpointResolver(loaderFor(FILES)).resolve('MonitorDetailsEndpoint', 'sentry.monitors.endpoints.details');
    assert.deepStrictEqual(endpoint?.owner, {team: 'CRONS', definedBy: 'MonitorEndpoint'});
  });

  test('follows a re-export through a package __init__', async () => {
    const endpoint = await new EndpointResolver(loaderFor(FILES)).resolve('MonitorDetailsEndpoint', 'sentry.monitors.endpoints');
    assert.strictEqual(endpoint?.path, 'src/sentry/monitors/endpoints/details.py');
  });

  test('treats the default owner on sentry.api.base.Endpoint as no owner', async () => {
    const endpoint = await new EndpointResolver(loaderFor(FILES)).resolve('TeamEndpoint', 'sentry.core.endpoints.team');
    assert.ok(endpoint);
    assert.strictEqual(endpoint.owner, undefined);
  });

  test('resolves a module-qualified base and dict.fromkeys publish_status', async () => {
    const endpoint = await new EndpointResolver(loaderFor(FILES)).resolve('TeamEndpoint', 'sentry.core.endpoints.team');
    assert.deepStrictEqual(
      endpoint?.methods.map(m => [m.method, m.publishStatus]),
      [
        ['GET', 'PRIVATE'],
        ['POST', 'PRIVATE'],
      ],
    );
  });

  test('returns undefined for a class that does not exist', async () => {
    const endpoint = await new EndpointResolver(loaderFor(FILES)).resolve('NopeEndpoint', 'sentry.core.endpoints.team');
    assert.strictEqual(endpoint, undefined);
  });
});
