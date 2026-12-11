const esbuild = require('esbuild');
const glob = require('glob');
const path = require('path');
const copyStaticFiles = require('esbuild-copy-static-files');
const { sentryEsbuildPlugin } = require('@sentry/esbuild-plugin');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

async function main() {
  const sharedOptions = {
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: production ? 'external' : false,
    sourcesContent: false,
    platform: 'node',
    outdir: 'dist/',
    logLevel: 'warning',
  };

  const extensionCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: ['src/extension.ts'],
    external: ['vscode'],
    plugins: [
      copyStaticFiles({
        src: './static',
        dest: './dist/static',
        dereference: true,
        force: true,
        recursive: true,
      }),
      // Only CI has the auth token, so local builds skip the upload.
      sentryEsbuildPlugin({
        disable: !process.env.CI,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        release: {
          name: process.env.RELEASE ? `sentry-routes-explorer@${process.env.RELEASE}` : undefined,
          finalize: false,
        },
        sourcemaps: {
          filesToDeleteAfterUpload: ['./dist/**/*.map'],
        },
      }),
      esbuildProblemMatcherPlugin,
    ],
  });

  // VS Code for the Web loads `browser` from package.json. It gets its own
  // bundle because Node built-ins only exist in the desktop extension host.
  const webExtensionCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: ['src/extension.ts'],
    outdir: 'dist/web/',
    platform: 'browser',
    external: ['vscode'],
    plugins: [webSentryPlugin, esbuildProblemMatcherPlugin],
  });

  const testCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: ['src/web/test/suite/extensionTests.ts'],
    outbase: 'src',
    external: ['vscode'],
    plugins: [testBundlePlugin, esbuildProblemMatcherPlugin],
  });

  // Runs the same analysis as the extension from a terminal, so counts and
  // parse gaps can be checked against a checkout without launching VS Code.
  const cliCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: ['src/cli/report.ts'],
    outbase: 'src',
    plugins: [esbuildProblemMatcherPlugin],
  });

  const contexts = [extensionCtx, webExtensionCtx, testCtx, cliCtx];
  if (watch) {
    await Promise.all(contexts.map(ctx => ctx.watch()));
  } else {
    await Promise.all(contexts.map(ctx => ctx.rebuild()));
    await Promise.all(contexts.map(ctx => ctx.dispose()));
  }
}

/**
 * For web extension, all tests, including the test runner, need to be bundled into
 * a single module that has a exported `run` function.
 * This plugin implements a virtual file extensionTests.ts that bundles all these together.
 * @type {import('esbuild').Plugin}
 */
const testBundlePlugin = {
  name: 'testBundlePlugin',
  setup(build) {
    build.onResolve({ filter: /[\/\\]extensionTests\.ts$/ }, args => {
      if (args.kind === 'entry-point') {
        return { path: path.resolve(args.path) };
      }
    });
    build.onLoad({ filter: /[\/\\]extensionTests\.ts$/ }, async () => {
      const srcRoot = path.join(__dirname, 'src');
      const files = await glob.glob('**/*.test.{ts,tsx}', { cwd: srcRoot, posix: true, ignore: ['node_modules/**'] });
      return {
        contents:
          `export { run } from './mochaTestRunner.ts';` +
          files.map(f => `import '../../../${f}';`).join(''),
        watchDirs: files.map(f => path.dirname(path.resolve(srcRoot, f))),
        watchFiles: files.map(f => path.resolve(srcRoot, f)),
      };
    });
  },
};

/**
 * Swaps `src/utils/sentry.ts` for `sentry.web.ts`, which has the same exports
 * without `@sentry/node`.
 * @type {import('esbuild').Plugin}
 */
const webSentryPlugin = {
  name: 'webSentryPlugin',
  setup(build) {
    build.onResolve({ filter: /[\/\\]utils[\/\\]sentry$/ }, args => ({
      path: path.resolve(args.resolveDir, `${args.path}.web.ts`),
    }));
  },
};

/**
 * This plugin hooks into the build process to print errors in a format that the problem matcher in
 * Visual Studio Code can understand.
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
  name: 'esbuild-problem-matcher',

  setup(build) {
    build.onStart(() => {
      console.log('[watch] build started');
    });
    build.onEnd(result => {
      result.errors.forEach(({ text, location }) => {
        console.error(`✘ [ERROR] ${text}`);
        if (location === null) {
          return;
        }
        console.error(`    ${location.file}:${location.line}:${location.column}:`);
      });
      console.log('[watch] build finished');
    });
  },
};

main().catch(e => {
  console.error(e);
  process.exit(1);
});
