# Sentry Routes Explorer

A VSCode/Cursor/etc extension to browse [getsentry/sentry](https://github.com/getsentry/sentry) by URL:

- the Django API endpoints: the URL tree, the handler for each HTTP method, and the team that owns each endpoint
- the frontend's page routes: every path the React router serves, from `static/app`, getsentry's `gsApp` overrides and `gsAdmin`, with the file that defines each route and the component it renders


## 🚀 Installation

You can install the latest version of Sentry Routes Explorer from the Visual Studio Marketplace or the Open VSX Registry:

 - https://marketplace.visualstudio.com/items?itemName=getsentry.sentry-routes-explorer
 - https://open-vsx.org/extension/getsentry/sentry-routes-explorer

The extension activates in workspaces that contain `src/sentry/api/urls.py` or `static/app/router/routes.tsx`.


## ✨ Features

In the Activity bar you can open the 'Sentry Routes' container, which has five views.

**API endpoints** (from `src/sentry/api/urls.py`):
- **Endpoints**: every endpoint under `/api/0/`, nested by path segment. A segment that is also an endpoint shows its endpoint class. Expand it to see one item per HTTP method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`). Click a method to open its `def`, also when it is in a base class or mixin (the class name is shown in brackets). The `public`/`experimental`/`private` label comes from the class's `publish_status`.
- **Endpoints by Name**: the full URL patterns as one sorted list.
- **Endpoints by Owner**: the full paths grouped by `ApiOwner`, with the endpoint count and the team slug. `ApiOwner` members that share a value (`FLAG` and `REPLAY` are both `replay`) share a group. Endpoints whose class could not be resolved are grouped under **No endpoint**.

**Page routes** (from `static/app/router/routes.tsx` and `static/gsAdmin/routes.tsx`):
- **Routes**: every path the browser can open, nested by path segment. Each item shows the component it renders, or `→ target` for a redirect. The icon tells pages (globe), redirects (arrow), layouts and path-only groups apart; a plain folder is a path segment that no route defines. Click an item to open the route object that defines it. Where several routes end at one path (a layout and its index page, for example), the others are listed under it.
- **Routes by Name**: the full paths as one sorted list, with pages and redirects.

Paths use the `/organizations/:orgId/...` form. A `withOrgPath` route also exists without that prefix on customer domains; the tooltip shows that form, and the filter matches it. Routes with `customerDomainOnlyRoute` show **customer domain only**.

**Filters**: the endpoint views share one filter, and the route views share another (the funnel icon in each title bar).
- Endpoints: each word must match the path, endpoint class, URL name or owner. `owner:NAME` matches only the owner, by member name or team slug, for example `owner:crons` or `owner:REPLAY`. **Filter Endpoints by Owner…** in the Endpoints by Owner title bar picks an owner from a list.
- Routes: each word must match the path (either form), component, route name, redirect target or kind, so `redirect` lists only redirects.

**Context menus**:
- Endpoints: **Go to Endpoint Class** (also inline), **Open URL Pattern** (the `re_path(...)` line) and **Copy Path**.
- Routes: **Go to Route Definition**, **Go to Component** (also inline; it follows the import, including `make(() => import(...))`, through re-exports and wrappers such as `withSubscription(X)` to the class or function) and **Copy Path**.

The views refresh when a file they read changes: a URL module, an endpoint file or `.github/CODEOWNERS` for endpoints, and a route file or a module it imports values from for routes.

### How ownership is found

1. The `owner = ApiOwner.X` on the endpoint class, or on the first class in its method resolution order that sets one.
2. The default `owner` on `sentry.api.base.Endpoint` (`UNOWNED`) does not count as a choice. If nothing else sets an owner, the first team in `.github/CODEOWNERS` for the endpoint's file is used. The view marks these routes with `· CODEOWNERS` and maps the team to its `ApiOwner` member where one has the same value.

### How it works

The extension parses the Python source statically in TypeScript. It does not need Sentry's virtualenv, and it runs the same in desktop VS Code and in VS Code for the Web.

- A small tokenizer and parser (`src/python/`) read the statements that URL modules and endpoint classes use: imports, assignments, `def`, `class`, `if` and `return`. It skips any other statement, and if a statement fails to parse it skips only that statement.
- The URL evaluator (`src/routes/evaluateUrls.ts`) starts at `sentry.api.urls.urlpatterns` and evaluates what the patterns need: list literals and `*spreads`, `include()` of lists, modules and module strings, helper functions such as `create_group_urls(...)` with their `if`/`return`, `+` on lists, and f-strings. It only follows the modules that this chain reaches. It does not glob for `urls.py`, because some `urls.py` files under `src/` are not part of the API.
- The endpoint resolver (`src/routes/endpoints.ts`) finds each `SomeEndpoint.as_view()` class through imports and re-exports. It then reads `owner`, `publish_status` and the handler `def`s across the class and its bases, in C3 linearization order.

Page routes are read the same way, with the TypeScript compiler's parser and a small evaluator (`src/pageRoutes/`) in place of running the app:

- It calls `buildRoutes()` in `static/app/router/routes.tsx` and reads `routes` in `static/gsAdmin/routes.tsx`. It evaluates what those need: object and array literals with spreads, template strings, imported constants, re-exports and enums, and helper functions with `const`, `if` and `return`, as well as `map`, `flatMap`, `filter` and `Object.values`.
- `routeHook('routes:…')` returns the matching entry of `GETSENTRY_OVERRIDES` in `static/gsApp/registerOverrides.tsx`, the same way `registerGsAppOverrides()` fills the hooks at runtime. So getsentry's routes appear under the parent that calls the hook.
- An imported component is not parsed, only recorded with its import. Wrappers such as `errorHandler(X)` and `withDomainRedirect(X)` are treated as `X`.
- A route is a redirect when it has `redirectTo`, or when its component's name contains `Redirect`, which is the same rule Sentry's route-map generator uses.

Running Django's resolver would be exact, but it needs a configured Sentry environment. Static parsing matches Django on the current checkout (see below), and it records anything it cannot resolve, so you can see the gaps. The **Sentry Routes** output channel lists them after each analysis.

### Accuracy on getsentry/sentry

Endpoint results on `master` at `3ecf01f9e2e`, compared with Django's own `URLResolver` walk of `sentry.api.urls`:

| | |
|---|---|
| URL modules reached | 5 (`sentry.api.urls`, `sentry.auth_v2.urls`, `sentry.notifications.platform.api.endpoints.urls`, `sentry.preprod.api.endpoints.urls`, `sentry.workflow_engine.endpoints.urls`) |
| Endpoints | 683 (Django: 683) |
| Endpoints with no resolved endpoint class | 0 |
| Endpoint class per endpoint | 683 of 683 match Django |
| HTTP methods per endpoint | 683 of 683 match Django |
| Distinct endpoint classes | 656 |
| Owner from the class or a base | 619 (all match Django, except where Django reports the enum alias `FLAG` for `REPLAY`) |
| Owner from the CODEOWNERS fallback | 37 (Django: 36 default `UNOWNED`, and 1 class that is not an `Endpoint`) |
| Endpoints with no owner at all | 0 |

Page route results on `master` at `ad4b60eedf9`, compared with the route map from `static/gsApp/generateRouteMap.spec.tsx` (Sentry's own walk of the router, with the getsentry overrides registered):

| | |
|---|---|
| Files read | 43 |
| Routes (sentry and getsentry) | 983: 673 pages, 192 redirects, 118 path-only groups |
| Routes (gsAdmin) | 59 |
| Route-map records (rendered, non-redirect routes, deduplicated like the generator) | 599 (route map: 599) |
| Records that differ | 5 each way, all from how the generator builds its map (below) |

The differences:
- The generator joins paths by string concatenation, so `new` + `settings/` is `newsettings/` and `*` under `*` is `/**`. react-router joins them with a `/`, as this extension does.
- The generator keeps the first route that normalizes to the same customer-domain URL, so which of `/share/issue/:shareId/` and `/organizations/:orgId/share/issue/:shareId/` (or of the org settings index and `organization/`) it keeps depends on walk order.

To print these numbers for a checkout:

```bash
pnpm run report -- ~/code/sentry --verbose
```

To compare the page routes with Sentry's route map, generate the map in the sentry checkout, then pass it to the report:

```bash
GENERATE_ROUTE_MAP=1 ROUTE_MAP_OUT=/tmp/routeMap.json pnpm exec jest static/gsApp/generateRouteMap.spec.tsx
```

```bash
pnpm run report -- ~/code/sentry --route-map=/tmp/routeMap.json
```

`pnpm run check-sentry ~/code/sentry` fails if any of a few long-lived endpoints and page routes is missing, or if anything did not resolve.


## 🖼️ Screenshots

![Endpoints and Routes views](./example-vscode-views.png)
![Routes view with the issue details routes expanded](./example-vscode-page-routes.png)
![Endpoints by Owner view with the CRONS group expanded](./example-vscode-by-owner.png)


## 📊 Diagnostics

This extension sends error reports to Sentry to help us identify and fix issues. It does not send performance data, file contents or source code.

- **What is sent**: errors thrown by the extension's commands, and errors from analyzing the routes. Each report has the error and its stack trace, the name of the command or step that failed, the IDE name and version, the extension version, and VS Code's anonymous machine ID.
- **How it is isolated**: the extension host is shared with other extensions, so the extension does not call `Sentry.init()`. It creates its own `NodeClient` and `Scope`, and it does not install global handlers for uncaught exceptions or unhandled rejections, so it does not report other extensions' errors.
- **VS Code for the Web**: nothing is sent. The Sentry Node SDK cannot load in a browser, so the web build leaves it out.

**To opt out**: open Settings and uncheck `sentry-routes-explorer.allowSendingDiagnostics`. Nothing is sent when VS Code's own telemetry is off (`telemetry.telemetryLevel`).


## 🐛 Bugs

Please file an issue [here](https://github.com/getsentry/vscode-sentry-routes-explorer/issues) for feature requests, bugs, missing documentation, or unexpected behavior.

Pull Requests are welcome and encouraged!


## 🖥️ Developing

Install the dependencies first:

```bash
pnpm install
```

Development processes can all be accomplished through the VSCode UI.

1. Open the "Run and Debug" view in the sidebar. (`SHIFT + CMD + D`)
2. Click the green "play" button at the top (`F5`), with "Run Extension" selected in the dropdown next to it.
3. A new window will open, with the extension loaded for your debugging
    - Open a checkout of the `getsentry/sentry` repo in it, to see something in the extension's tree views!
    - Select the 'Sentry Routes' icon in the sidebar to see the views

Notice the 'Debug Console' in the host window. Any `console.log` messages from the extension will be printed here. You can also set breakpoints in your code inside TypeScript files like `src/extension.ts` to debug. The 'Sentry Routes' output channel lists the counts and any unresolved routes after each analysis.

The extension will rebuild in the background as you edit files, but the debug window will not reload to show changes.
To reload the debug window with the latest build of the extension run 'Developer: Reload Window' (`CTRL + OPT + CMD + L`) from the command palette.

**Checks**:
```bash
# Type check, lint and find unused code
pnpm run check-types
pnpm run lint
pnpm run knip

# Unit tests, in VS Code for the Web with small in-memory fixtures
pnpm test

# Check the analysis against a sentry checkout
pnpm run check-sentry ~/code/sentry

# Try the extension in a browser against a sentry checkout
pnpm run run-in-browser -- ~/code/sentry
```


## 🧪 Testing CI Locally

You can test the GitHub Actions workflow locally using [nektos/act](https://github.com/nektos/act) which depends on Docker.

**Install act**:
```bash
brew install act
```

**Available commands**:
```bash
# List all jobs in the workflow
pnpm run ci:list

# Run the build job (most common for development)
pnpm run ci:build

# Run build with verbose output for debugging
pnpm run ci:build:verbose

# See what would run without executing (dry-run)
pnpm run ci:all:dryrun

# Run all jobs (requires .secrets file)
pnpm run ci:all
```

**Notes**:
- The build job runs on all branches and doesn't require secrets
- The publish job only runs on `main` or `releases/*` branches and requires secrets
- Copy `.secrets.example` to `.secrets` and fill in values if you need to test the publish job


## Publishing

New versions are published automatically to the Visual Studio Marketplace and the Open VSX Registry by the GitHub Actions workflow (`.github/workflows/build.yml`) on every push to `main`. The version comes from the conventional commit messages since the last `v*` tag.

Releases are also tracked in Sentry (`sentry-routes-explorer@<version>`, with sourcemaps) and on GitHub (the `.vsix` is attached to each release).

Publishing depends on a few security tokens, stored as repository secrets:
- `SENTRY_AUTH_TOKEN`: a [Sentry organization auth token](https://sentry.sentry.io/settings/auth-tokens/) to create releases and upload sourcemaps.
- `VS_MARKETPLACE_TOKEN`: an [Azure DevOps personal access token](https://dev.azure.com/ecosystem-member-1/_usersSettings/tokens) to publish to the Visual Studio Marketplace.
    This token has a 1 year expiration, and will need to be rotated.
    Scopes: `Extensions=Read & Manage` & `Marketplace=Publish`
- `OVSX_REGISTRY_TOKEN`: an [Open VSX access token](https://open-vsx.org/user-settings/tokens) for a member of the `getsentry` namespace.

The Sentry org (`sentry`) and project (`vscode-sentry-routes-explorer`) are plain values in the workflow, not secrets. GitHub drops job outputs that contain a secret's value, and `sentry` is part of the `.vsix` filename.

To build a `.vsix` locally, for example to upload it by hand:
```bash
pnpm run vsix
```


## License

[MIT ©](https://github.com/getsentry/vscode-sentry-routes-explorer/blob/main/LICENSE)
