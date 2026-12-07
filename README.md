# Sentry Routes Explorer

A VS Code extension that shows the Django API routes of a [getsentry/sentry](https://github.com/getsentry/sentry) checkout. Browse the URL tree, jump to each `GET`/`POST`/`PUT`/`PATCH`/`DELETE` handler, and see which team owns each route.

![Routes and By Owner views, filtered to monitor routes, with a PUT handler opened](./example-vscode-views.png)

![By Owner view with the CRONS group expanded](./example-vscode-by-owner.png)

## Views

The extension adds a **Sentry Routes** container to the activity bar with two views:

- **Routes**: every route under `/api/0/`, nested by path segment. A segment that is also a route shows its endpoint class. Expand it to see one item per HTTP method. Click a method to open its `def`, which can be in a base class or mixin (the class name is shown in brackets). The `public`/`experimental`/`private` label comes from the class's `publish_status`.
- **By Owner**: the full paths grouped by `ApiOwner`, with the route count and the team slug. `ApiOwner` members that share a value (`FLAG` and `REPLAY` are both `replay`) share a group. Routes whose endpoint could not be resolved are grouped under **No endpoint**.

Both views share one filter (the funnel icon, or **Sentry Routes: Filter Routes…**). Each word must match the path, endpoint class, URL name or owner. `owner:NAME` matches only the owner, by member name or team slug, for example `owner:crons` or `owner:REPLAY`. **Filter by Owner…** in the By Owner title bar picks an owner from a list.

Each route has **Go to Endpoint Class** (inline), **Open URL Pattern** (the `re_path(...)` line) and **Copy Path** in its context menu.

The views refresh when a URL module, an endpoint file they read, or `.github/CODEOWNERS` changes. The extension activates in workspaces that contain `src/sentry/api/urls.py`.

## How ownership is found

1. The `owner = ApiOwner.X` on the endpoint class, or on the first class in its method resolution order that sets one.
2. The default `owner` on `sentry.api.base.Endpoint` (`UNOWNED`) does not count as a choice. If nothing else sets an owner, the first team in `.github/CODEOWNERS` for the endpoint's file is used. The view marks these routes with `· CODEOWNERS` and maps the team to its `ApiOwner` member where one has the same value.

## How it works

The extension parses the Python source statically in TypeScript. It does not need Sentry's virtualenv, and it runs the same in desktop VS Code and in VS Code for the Web.

- A small tokenizer and parser (`src/python/`) read the statements that URL modules and endpoint classes use: imports, assignments, `def`, `class`, `if` and `return`. It skips any other statement, and if a statement fails to parse it skips only that statement.
- The URL evaluator (`src/routes/evaluateUrls.ts`) starts at `sentry.api.urls.urlpatterns` and evaluates what the patterns need: list literals and `*spreads`, `include()` of lists, modules and module strings, helper functions such as `create_group_urls(...)` with their `if`/`return`, `+` on lists, and f-strings. It only follows the modules that this chain reaches. It does not glob for `urls.py`, because some `urls.py` files under `src/` are not part of the API.
- The endpoint resolver (`src/routes/endpoints.ts`) finds each `SomeEndpoint.as_view()` class through imports and re-exports. It then reads `owner`, `publish_status` and the handler `def`s across the class and its bases, in C3 linearization order.

Running Django's resolver would be exact, but it needs a configured Sentry environment. Static parsing matches Django on the current checkout (see below), and it records any route it cannot resolve, so you can see the gaps. The **Sentry Routes** output channel lists them after each analysis.

### Accuracy on getsentry/sentry

Results on `master` at `3ecf01f9e2e`, compared with Django's own `URLResolver` walk of `sentry.api.urls`:

| | |
|---|---|
| URL modules reached | 5 (`sentry.api.urls`, `sentry.auth_v2.urls`, `sentry.notifications.platform.api.endpoints.urls`, `sentry.preprod.api.endpoints.urls`, `sentry.workflow_engine.endpoints.urls`) |
| Routes | 683 (Django: 683) |
| Routes with no resolved endpoint | 0 |
| Endpoint class per route | 683 of 683 match Django |
| HTTP methods per route | 683 of 683 match Django |
| Distinct endpoint classes | 656 |
| Owner from the class or a base | 619 (all match Django, except where Django reports the enum alias `FLAG` for `REPLAY`) |
| Owner from the CODEOWNERS fallback | 37 (Django: 36 default `UNOWNED`, and 1 class that is not an `Endpoint`) |
| Endpoints with no owner at all | 0 |

To print these numbers for a checkout:

```bash
pnpm run report -- ~/code/sentry --verbose
```

## Development

```bash
pnpm install
```

Press F5 in VS Code to start an Extension Development Host. Then open a Sentry checkout in it.

```bash
pnpm run check-types
```

```bash
pnpm run lint
```

```bash
pnpm run knip
```

```bash
pnpm test
```

The tests run in VS Code for the Web through `@vscode/test-web`, and they use small in-memory fixtures. To try the extension in a browser against a checkout:

```bash
pnpm run run-in-browser -- ~/code/sentry
```
