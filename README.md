# Sentry Routes Explorer

A VSCode/Cursor/etc extension to browse the Django API routes of [getsentry/sentry](https://github.com/getsentry/sentry): the URL tree, the handler for each HTTP method, and the team that owns each route.


## 🚀 Installation

You can install the latest version of Sentry Routes Explorer from the Visual Studio Marketplace or the Open VSX Registry:

 - https://marketplace.visualstudio.com/items?itemName=getsentry.sentry-routes-explorer
 - https://open-vsx.org/extension/getsentry/sentry-routes-explorer

The extension activates in workspaces that contain `src/sentry/api/urls.py`.


## ✨ Features

- In the Activity bar you can open the 'Sentry Routes' container, which has two views:
    - **Routes**: every route under `/api/0/`, nested by path segment. A segment that is also a route shows its endpoint class. Expand it to see one item per HTTP method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`). Click a method to open its `def`, also when it is in a base class or mixin (the class name is shown in brackets). The `public`/`experimental`/`private` label comes from the class's `publish_status`.
    - **By Owner**: the full paths grouped by `ApiOwner`, with the route count and the team slug. `ApiOwner` members that share a value (`FLAG` and `REPLAY` are both `replay`) share a group. Routes whose endpoint could not be resolved are grouped under **No endpoint**.

- Both views share one filter (the funnel icon, or **Sentry Routes: Filter Routes…**):
    - Each word must match the path, endpoint class, URL name or owner.
    - `owner:NAME` matches only the owner, by member name or team slug, for example `owner:crons` or `owner:REPLAY`.
    - **Filter by Owner…** in the By Owner title bar picks an owner from a list.

- Each route has **Go to Endpoint Class** (inline), **Open URL Pattern** (the `re_path(...)` line) and **Copy Path** in its context menu.

- The views refresh when a URL module, an endpoint file they read, or `.github/CODEOWNERS` changes.

### How ownership is found

1. The `owner = ApiOwner.X` on the endpoint class, or on the first class in its method resolution order that sets one.
2. The default `owner` on `sentry.api.base.Endpoint` (`UNOWNED`) does not count as a choice. If nothing else sets an owner, the first team in `.github/CODEOWNERS` for the endpoint's file is used. The view marks these routes with `· CODEOWNERS` and maps the team to its `ApiOwner` member where one has the same value.

### How it works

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


## 🖼️ Screenshots

![Routes and By Owner views, filtered to monitor routes, with a PUT handler opened](./example-vscode-views.png)
![By Owner view with the CRONS group expanded](./example-vscode-by-owner.png)


## 📊 Diagnostics

This extension sends error reports to Sentry to help us identify and fix issues. It does not send performance data, file contents or source code.

- **What is sent**: errors thrown by the extension's commands, and errors from analyzing the routes. Each report has the error and its stack trace, the name of the command or step that failed, the IDE name and version, the extension version, and VS Code's anonymous machine ID.
- **How it is isolated**: the extension host is shared with other extensions, so the extension does not call `Sentry.init()`. It creates its own `NodeClient` and `Scope`, and it does not install global handlers for uncaught exceptions or unhandled rejections, so it does not report other extensions' errors.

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
