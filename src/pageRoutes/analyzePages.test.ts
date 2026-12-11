import * as assert from '../test-utils/assert';
import {memoryReader, tsx} from '../test-utils/fixtures';
import {analyzePages, findComponent, joinPath, type PageRoute} from './analyzePages';
import {matchesPageFilter, primaryRoute} from './filter';
import {JsModuleLoader} from './jsModules';
import {toRouteMapRecords} from './routeMap';

const FILES: Record<string, string> = {
  'static/app/router/routes.tsx': tsx`
    import {makeLazyloadComponent as make} from 'sentry/makeLazyloadComponent';
    import {getOverride} from 'sentry/overrideRegistry';
    import {errorHandler} from 'sentry/utils/errorHandler';
    import {App} from 'sentry/views/app';
    import {OverviewWrapper} from 'sentry/views/issueList/overviewWrapper';
    import {OrganizationLayout} from 'sentry/views/organizationLayout';
    import {LegacyDrawerRedirect} from 'sentry/views/issueDetails/legacyRedirect';
    import {redirectDeprecatedProjectRoute} from 'sentry/views/projects/redirect';
    import {ModuleName, MODULE_BASE_URLS, Tab, TabPaths} from 'sentry/views/insights/types';
    import {feedbackRoutes} from './feedbackRoutes';
    import {translateSentryRoute} from './translateSentryRoute';
    import type {SentryRouteObject} from './types';

    const routeHook = (name: string): SentryRouteObject => {
      return getOverride(name)?.() ?? {};
    };

    function buildRoutes() {
      const settingsRoutes: SentryRouteObject = {
        path: '/settings/',
        withOrgPath: false,
        children: [
          {index: true, component: make(() => import('sentry/views/settings/settingsIndex'))},
          {path: ':orgId/', children: [routeHook('routes:org-settings')]},
        ],
      };
      const moduleRoutes = Object.values(ModuleName)
        .map(name => (MODULE_BASE_URLS[name] ? {path: \`\${MODULE_BASE_URLS[name]}/\`, component: make(() => import('sentry/views/insights/module'))} : null))
        .filter(route => route !== null);
      const issueTabs = (forCustomerDomain: boolean): SentryRouteObject[] => [
        {index: true, redirectTo: forCustomerDomain ? '/issues/' : '/organizations/:orgId/issues/'},
        {path: TabPaths[Tab.EVENTS], component: make(() => import('sentry/views/issueDetails/events'))},
      ];
      const issueRoutes: SentryRouteObject = {
        path: '/issues/',
        withOrgPath: true,
        children: [
          {index: true, component: errorHandler(OverviewWrapper)},
          ...[':groupId/', 'legacy/:groupId/'].flatMap(prefix => [
            {path: \`\${prefix}activity/\`, component: LegacyDrawerRedirect},
          ]),
          {path: ':groupId/', children: issueTabs(false)},
        ],
      };
      const organizationRoutes: SentryRouteObject = {
        component: errorHandler(OrganizationLayout),
        children: [
          settingsRoutes,
          issueRoutes,
          {path: '/insights/', withOrgPath: true, children: moduleRoutes},
          feedbackRoutes(),
          {path: '/:orgId/:projectId/', children: [{index: true, component: errorHandler(redirectDeprecatedProjectRoute(({orgId}) => \`/\${orgId}/\`))}]},
        ],
      };
      const appRoutes: SentryRouteObject = {
        component: () => null,
        children: [
          {
            path: '/',
            component: errorHandler(App),
            children: [
              {path: '/share/group/:shareId/', redirectTo: '/share/issue/:shareId/'},
              {path: '/restore/', component: make(() => import('sentry/views/restore')), customerDomainOnlyRoute: true},
              routeHook('routes:root'),
              organizationRoutes,
            ],
          },
        ],
      };
      return [translateSentryRoute(appRoutes)];
    }

    export {buildRoutes};
  `,
  'static/app/router/feedbackRoutes.tsx': tsx`
    import {makeLazyloadComponent as make} from 'sentry/makeLazyloadComponent';

    export const feedbackRoutes = () => ({
      path: 'feedback/',
      component: make(() => import('sentry/views/feedback')),
    });
  `,
  'static/app/views/insights/types.tsx': tsx`
    export enum ModuleName {
      HTTP = 'http',
      DB = 'db',
      OTHER = 'other',
    }
    export enum Tab {
      DETAILS,
      EVENTS,
    }
    export {MODULE_BASE_URLS} from './urls';
    export * from './tabs';
  `,
  'static/app/views/insights/urls.ts': tsx`
    import {ModuleName} from './types';
    import {BASE_URL as DB_BASE_URL} from './database/settings';

    export const MODULE_BASE_URLS: Record<ModuleName, string> = {
      [ModuleName.HTTP]: 'http',
      [ModuleName.DB]: DB_BASE_URL,
      [ModuleName.OTHER]: '',
    };
  `,
  'static/app/views/insights/database/settings.ts': tsx`
    export const BASE_URL = 'database';
  `,
  'static/app/views/insights/tabs.ts': tsx`
    import {Tab} from './types';

    export const TabPaths: Record<Tab, string> = {
      [Tab.DETAILS]: '',
      [Tab.EVENTS]: 'events/',
    };
  `,
  'static/app/views/organizationLayout/index.tsx': tsx`
    import {Outlet} from 'react-router';

    // A comment so the component is not on the first line.
    export function OrganizationLayout() {
      return <Outlet />;
    }
  `,
  'static/app/views/settings/settingsIndex.tsx': tsx`
    export default function SettingsIndex() {
      return null;
    }
  `,
  'static/gsApp/registerOverrides.tsx': tsx`
    import {rootRoutes} from 'getsentry/overrides/rootRoutes';
    import {seerSettingsRoutes} from 'getsentry/overrides/seerSettingsRoutes';

    const GETSENTRY_OVERRIDES: Partial<Overrides> = {
      'routes:root': rootRoutes,
      'routes:org-settings': seerSettingsRoutes,
      'component:something': () => null,
    };
  `,
  'static/gsApp/overrides/rootRoutes.tsx': tsx`
    import {makeLazyloadComponent as make} from 'sentry/makeLazyloadComponent';

    export const rootRoutes = (): SentryRouteObject => ({
      children: [
        {path: '/checkout/:orgId/', children: [{index: true, component: make(() => import('getsentry/views/decideCheckout'))}]},
      ],
    });
  `,
  'static/gsApp/overrides/seerSettingsRoutes.ts': tsx`
    import {t} from 'sentry/locale';
    import {makeLazyloadComponent as make} from 'sentry/makeLazyloadComponent';

    export const seerSettingsRoutes = (): SentryRouteObject => ({
      path: 'seer/',
      name: t('Seer'),
      component: make(() => import('getsentry/views/seerAutomation/index')),
    });
  `,
  'static/gsAdmin/routes.tsx': tsx`
    import {translateSentryRoute} from 'sentry/router/translateSentryRoute';
    import {Customers} from 'admin/views/customers';

    function buildRoutes() {
      const routes = {
        path: '/_admin/',
        children: [{path: 'customers/', children: [{index: true, component: Customers}]}],
      };
      return [translateSentryRoute(routes)];
    }

    export const routes = buildRoutes();
  `,
};

async function run() {
  const loader = new JsModuleLoader(memoryReader(FILES));
  return {loader, ...(await analyzePages(loader))};
}

function byPath(routes: PageRoute[], path: string): PageRoute[] {
  return routes.filter(route => route.path === path);
}

suite('analyzePages', () => {
  test('joins nested paths, and absolute child paths replace the parent', async () => {
    const {routes, problems} = await run();
    assert.deepStrictEqual(problems, []);
    assert.deepStrictEqual(byPath(routes, '/settings/').map(r => [r.kind, r.index]), [
      ['group', false],
      ['page', true],
    ]);
    assert.strictEqual(byPath(routes, '/share/group/:shareId/')[0]?.redirectTo, '/share/issue/:shareId/');
    assert.strictEqual(byPath(routes, '/feedback/')[0]?.component?.label, 'sentry/views/feedback');
  });

  test('adds the org prefix to withOrgPath routes and keeps the customer-domain form', async () => {
    const {routes} = await run();
    const issues = byPath(routes, '/organizations/:orgId/issues/').find(r => r.index);
    assert.strictEqual(issues?.customerDomainPath, '/issues/');
    assert.strictEqual(issues?.component?.label, 'OverviewWrapper');
    const restore = byPath(routes, '/restore/')[0];
    assert.strictEqual(restore?.customerDomainOnly, true);
    assert.strictEqual(restore?.customerDomainPath, undefined);
  });

  test('evaluates enums, re-exports, template strings and array helpers', async () => {
    const {routes} = await run();
    const insights = routes.filter(r => r.path.startsWith('/organizations/:orgId/insights/') && r.kind === 'page').map(r => r.path);
    assert.deepStrictEqual(insights, ['/organizations/:orgId/insights/http/', '/organizations/:orgId/insights/database/']);
    assert.deepStrictEqual(byPath(routes, '/organizations/:orgId/issues/:groupId/events/').map(r => r.component?.label), ['sentry/views/issueDetails/events']);
    assert.deepStrictEqual(byPath(routes, '/organizations/:orgId/issues/:groupId/').find(r => r.index)?.redirectTo, '/organizations/:orgId/issues/');
  });

  test('marks redirect components and redirect factories as redirects', async () => {
    const {routes} = await run();
    assert.deepStrictEqual(
      routes.filter(r => r.path.endsWith('/activity/')).map(r => [r.path, r.kind]),
      [
        ['/organizations/:orgId/issues/:groupId/activity/', 'redirect'],
        ['/organizations/:orgId/issues/legacy/:groupId/activity/', 'redirect'],
      ],
    );
    assert.strictEqual(byPath(routes, '/:orgId/:projectId/').find(r => r.index)?.kind, 'redirect');
  });

  test('splices getsentry hook routes in where the hook is called', async () => {
    const {routes} = await run();
    const seer = byPath(routes, '/settings/:orgId/seer/')[0];
    assert.strictEqual(seer?.name, 'Seer');
    assert.strictEqual(seer?.definition.path, 'static/gsApp/overrides/seerSettingsRoutes.ts');
    assert.strictEqual(seer?.definition.line, 3);
    assert.strictEqual(byPath(routes, '/checkout/:orgId/').find(r => r.index)?.component?.label, 'getsentry/views/decideCheckout');
  });

  test('records pathless layouts, inline components and the gsAdmin tree', async () => {
    const {routes} = await run();
    const layouts = routes.filter(r => r.kind === 'layout').map(r => r.component?.label);
    assert.deepStrictEqual(layouts, ['component', 'OrganizationLayout']);
    const admin = byPath(routes, '/_admin/customers/').find(r => r.index);
    assert.strictEqual(admin?.app, 'admin');
    assert.strictEqual(admin?.component?.label, 'Customers');
  });

  test('finds component files through imports', async () => {
    const {routes, loader} = await run();
    const layout = routes.find(r => r.component?.label === 'OrganizationLayout')!;
    assert.deepStrictEqual(await findComponent(loader, layout.component!), {path: 'static/app/views/organizationLayout/index.tsx', line: 3});
    const settings = byPath(routes, '/settings/').find(r => r.index)!;
    assert.deepStrictEqual(await findComponent(loader, settings.component!), {path: 'static/app/views/settings/settingsIndex.tsx', line: 0});
    const missing = byPath(routes, '/feedback/')[0];
    assert.strictEqual(await findComponent(loader, missing.component!), undefined);
  });

  test('follows exports to the component declaration', async () => {
    const loader = new JsModuleLoader(
      memoryReader({
        'routes.tsx': tsx`
          import {make} from 'make';
          import {Barrel} from './barrel';
          import {Star} from './star';
          const routes = [
            {path: '/wrapped/', component: make(() => import('./wrapped'))},
            {path: '/styled/', component: make(() => import('./styled'))},
            {path: '/barrel/', component: Barrel},
            {path: '/star/', component: Star},
            {path: '/inline/', component: make(() => import('./inline'))},
          ];
        `,
        'wrapped.tsx': tsx`
          import {withSubscription} from './hoc';
          import Inner from './inner';
          export default withSubscription(memo(Inner));
        `,
        'inner.tsx': tsx`
          // A comment so the component is not on the first line.
          class Inner extends Component {}
          export default Inner;
        `,
        'styled.tsx': tsx`
          const Base = () => null;
          export default styled(Base)\`color: red;\`;
        `,
        'barrel.tsx': tsx`
          export {Page as Barrel} from './page';
        `,
        'star.tsx': tsx`
          export * from './nothing';
          export * from './page';
        `,
        'page.tsx': tsx`
          import {thing} from 'thing';
          export function Page() {}
          export const Star = () => null;
        `,
        'inline.tsx': tsx`
          export default () => null;
        `,
      }),
    );
    const {routes} = await analyzePages(loader, [{app: 'test', path: 'routes.tsx', binding: 'routes'}]);
    const find = async (path: string) => findComponent(loader, routes.find(r => r.path === path)!.component!);
    assert.deepStrictEqual(await find('/wrapped/'), {path: 'inner.tsx', line: 1});
    assert.deepStrictEqual(await find('/styled/'), {path: 'styled.tsx', line: 0});
    assert.deepStrictEqual(await find('/barrel/'), {path: 'page.tsx', line: 1});
    assert.deepStrictEqual(await find('/star/'), {path: 'page.tsx', line: 2});
    assert.deepStrictEqual(await find('/inline/'), {path: 'inline.tsx', line: 0});
  });

  test('treats a shorthand component that is undefined as no component', async () => {
    const loader = new JsModuleLoader(
      memoryReader({
        'routes.tsx': tsx`
          const component = undefined;
          const routes = [{path: '/group/', component, children: [{path: 'child/'}]}];
        `,
      }),
    );
    const {routes, problems} = await analyzePages(loader, [{app: 'test', path: 'routes.tsx', binding: 'routes'}]);
    assert.deepStrictEqual(problems, []);
    assert.strictEqual(routes.find(r => r.path === '/group/')?.kind, 'group');
  });

  test('reports values it cannot evaluate without dropping the rest', async () => {
    const loader = new JsModuleLoader(
      memoryReader({
        'routes.tsx': tsx`
          const routes = [
            {path: '/known/'},
            {path: someGlobal, children: [{path: 'child/', redirectTo: '/known/'}]},
          ];
        `,
      }),
    );
    const {routes, problems} = await analyzePages(loader, [{app: 'test', path: 'routes.tsx', binding: 'routes'}]);
    assert.deepStrictEqual(routes.map(r => r.path), ['/known/', '/{?}', '/{?}/child/']);
    assert.strictEqual(problems.length, 1);
    assert.ok(problems[0].message.includes('someGlobal'));
    assert.deepStrictEqual(problems[0].location, {path: 'routes.tsx', line: 2});
  });
});

suite('page route helpers', () => {
  test('joinPath follows react-router', () => {
    assert.strictEqual(joinPath('', '/'), '/');
    assert.strictEqual(joinPath('/', 'issues/'), '/issues/');
    assert.strictEqual(joinPath('/monitors/new', 'settings/'), '/monitors/new/settings/');
    assert.strictEqual(joinPath('/issues/', '/settings/'), '/settings/');
    assert.strictEqual(joinPath('/issues/', undefined), '/issues/');
  });

  test('filters on path, component and kind', async () => {
    const {routes} = await run();
    const matching = (filter: string) => routes.filter(r => r.kind !== 'layout' && matchesPageFilter(r, filter)).map(r => r.path);
    assert.deepStrictEqual(matching('decideCheckout'), ['/checkout/:orgId/']);
    assert.deepStrictEqual(matching('redirect share'), ['/share/group/:shareId/']);
    assert.deepStrictEqual(matching('/issues/ overview'), ['/organizations/:orgId/issues/']);
  });

  test('prefers a page over a group, and the route with a path over its index', async () => {
    const {routes} = await run();
    assert.strictEqual(primaryRoute(byPath(routes, '/settings/'))?.index, true);
    const checkout = primaryRoute(byPath(routes, '/checkout/:orgId/'));
    assert.strictEqual(checkout?.kind, 'page');
  });

  test('lists route-map records the way sentry dedupes them', async () => {
    const {routes} = await run();
    const records = toRouteMapRecords(routes);
    assert.ok(records.some(r => r.url === '/organizations/:orgId/insights/http/' && r.component === 'sentry/views/insights/module'));
    assert.ok(!records.some(r => r.url === '/insights/http/'), 'the customer-domain form is a duplicate');
    assert.ok(records.some(r => r.url === '/restore/'), 'customer-domain-only routes keep their only form');
    assert.ok(!records.some(r => r.url.startsWith('/_admin/')), 'gsAdmin is not part of the route map');
  });
});

suite('JsModuleLoader', () => {
  test('resolves aliases, relative paths and index files', async () => {
    const loader = new JsModuleLoader(memoryReader(FILES));
    assert.strictEqual(await loader.resolve('sentry/views/organizationLayout', 'x.tsx'), 'static/app/views/organizationLayout/index.tsx');
    assert.strictEqual(await loader.resolve('./urls', 'static/app/views/insights/types.tsx'), 'static/app/views/insights/urls.ts');
    assert.strictEqual(await loader.resolve('../router/feedbackRoutes', 'static/app/views/x.tsx'), 'static/app/router/feedbackRoutes.tsx');
    assert.strictEqual(await loader.resolve('react-router', 'static/app/router/routes.tsx'), undefined);
  });

  test('does not resolve paths above the workspace root', async () => {
    const reader = memoryReader(FILES);
    const loader = new JsModuleLoader(reader);
    assert.strictEqual(await loader.resolve('sentry/../../../outside', 'x.tsx'), undefined);
    assert.strictEqual(await loader.resolve('../../outside', 'static/x.tsx'), undefined);
    assert.ok(reader.reads.every(path => !path.includes('..')), reader.reads.join(', '));
  });
});
