# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

The source and build pipeline for the blog at https://jeffy.info ("thirty-four").
It is an **isomorphic service worker rendering** site: the same routing and
templating code runs in two places:

1. **Cloudflare Worker** (`src/service-worker/cf-sw.ts`, ES module format) —
   renders HTML at the edge, reading static JSON through the Workers Static
   Assets binding (`env.ASSETS`). Only `/` and `/*.html` run the Worker first
   (`runWorkerFirst` in `cloudflare.config.ts`); other files in `dist/` are served
   directly as static assets.
2. **Browser service worker** (`src/service-worker/service-worker.ts`) — once
   installed, renders the same HTML locally from cached JSON using Workbox.

Both entry points call `registerRoutes(router, loadStatic)` from
`src/service-worker/shared/common.ts` with their own Workbox `Router`; they
differ only in how `loadStatic` fetches a resource and how requests reach the
router (a `fetch` listener in the browser, `router.handleRequest()` in the
Worker's `fetch` handler). Keep shared logic in `shared/` so the two stay in sync.

There is no server-side HTML at build time. Posts are compiled to JSON, and
HTML is streamed at request time (`workbox-streams`) as
`start.hbs` + (`index.hbs` | `page.hbs` | `error.hbs`) + `end.hbs`.

## Layout

```
site/
  posts/YYYY/MM/DD/<slug>.md   Blog posts (markdown + YAML front matter)
  templates/*.hbs              Tempura templates (Handlebars-like syntax)
  styles.css                   Site CSS (minified + hashed at build)
  site.json                    Site metadata (title, author, social handles…)
src/
  build/main.ts                Build entry point (`npm run build`)
  build/lib.ts                 Build helpers: markdown, RSS, esbuild, hashing
  build/check-links.ts         External link checker over built post JSON
  service-worker/              Worker + browser SW entry points (see above)
    shared/common.ts           Route definitions (`/`, `/*.html`, default)
    shared/templates.ts        Imports the .hbs templates (compiled by tempura's esbuild plugin)
    shared/revisionedAssetsPlugin.ts  Workbox plugin that evicts old hashed assets
    shared/URLPatternMatcher.ts       URLPattern -> Workbox route matcher
  window/*.ts                  Page-side scripts, each bundled to dist/static/<name>.js
  shared/                      Types and constants shared by all contexts
test/*.test.ts                 node:test suites run against dist/ (see Commands)
static/                        Images, web app manifest, logo; copied to dist/static
cloudflare.config.ts           Cloudflare Worker config for the `cf` CLI (dev / staging / production modes)
wrangler.config.ts             Build settings for Wrangler, which `cf` uses to build this project
```

## Build pipeline (`src/build/main.ts`)

Order matters:

1. Empty `dist/`, copy `static/` → `dist/static/`.
2. Each `site/posts/**/*.md` → `dist/static/YYYY/MM/DD/<slug>.json`
   (`{content: html, page: frontMatter}`). The **date and URL come from the
   file path**, not front matter; a post outside a `YYYY/MM/DD` path throws.
3. Write `dist/feed.xml` (RSS) and `dist/static/collections.json` (post index,
   sorted newest first).
4. Bundle `src/window/*.ts` (ESM) and minify `site/*.css` into `dist/static/`.
5. Rename every `dist/static/**/*.{css,js}` to `<hash>~<name>` (8-char
   base64url SHA-256) and write `dist/asset-manifest.json` mapping
   `name -> /static/<hash>~<name>`.
6. Bundle the service workers to `dist/cf-sw.js` and `dist/service-worker.js`.
   These **import `dist/asset-manifest.json`**, so they must be bundled last.
   `cf-sw.js` is bundled as ESM; `service-worker.js` as an IIFE.
7. Write `dist/.assetsignore` so `cf-sw.js` and `asset-manifest.json` aren't
   uploaded as public static assets.

Templates reference assets through `assetManifest['<name>.js']`, never by a
literal path. A new window script is picked up automatically: add
`src/window/foo.ts`, then reference `assetManifest['foo.js']` (or list
`foo.js` under a post's `scripts:` front matter).

## Commands

Node version: see `.nvmrc` / `volta` in `package.json` (Node 26; the `cf` CLI needs ^22.23, ^24.22 or ^26.12).

In Claude Code cloud sessions, use the `jeffy-info` environment. Its setup
script installs the Node version in `.nvmrc` with nvm, links it into
`/root/.local/bin` (ahead of the image's default Node 22 on `PATH`) and runs
`npm ci`. The Default environment has no setup script, so it runs Node 22,
where tests that use `RegExp.escape` fail. If `node --version` isn't the
`.nvmrc` version, run `. /opt/nvm/nvm.sh && nvm install` in the repo
before building or testing.

```sh
npm ci
npm run build         # produce dist/
npm test              # build, then run node:test suites in test/ against dist/
npm run check-links   # HEAD-request external links in built posts (needs network; run after build)
npm run format        # oxfmt: format the repo in place
npm run format:check  # oxfmt --check: report unformatted files
npm run lint          # oxlint
npm run dev           # cf dev --mode staging: local dev server
npm run stage         # cf deploy --mode staging (needs Cloudflare auth)
```

`ENVIRONMENT_NAME=staging` disables minification and sets the browser SW's
`process.env.NODE_ENV` to `development` (verbose Workbox logging).

`npm test` runs `node --test` over `test/**/*.test.ts` after a `pretest`
build. `test/build.test.ts` checks the build output (hashed assets and the
manifest, post JSON, `collections.json`, RSS); `test/worker.test.ts` imports
`dist/cf-sw.js` and calls its `fetch` handler with a fake `ASSETS` binding
that serves files from `dist/` (honoring `.assetsignore`), so it covers the
shared routes and templates end to end. Test files follow the same
erasable-syntax rules as `src/build/`, since Node runs them directly.

GitHub Actions (`.github/workflows/test.yml`) runs `npm test` on pushes to
`cf-worker` and on pull requests.

There is no `tsconfig.json`/type-check step;
the build scripts in `src/build/` run directly under Node's native type
stripping, and everything else is bundled by esbuild (neither checks types).
Because Node runs `src/build/` and what it imports without bundling, those
files must use only erasable syntax (no `enum`, `namespace` or parameter
properties), write relative imports with the `.ts` extension, and use
`import type` for type-only imports. Verify changes with `npm run build` and, for runtime behavior,
`npm run dev`. Do not run `publish`/`stage` unless explicitly asked — they
deploy to Cloudflare.

## Writing posts

Create `site/posts/YYYY/MM/DD/<slug>.md`:

```markdown
---
title: Post title
excerpt: One-line summary shown on the index and in RSS.
tags:
  - post
scripts: # optional: window bundles to load on this page
  - mastodon.js
---

Body in markdown. Raw HTML is allowed.
```

Markdown is rendered by markdown-it with heading anchors and highlight.js
(use fenced blocks with a language). Images go in `static/images/` and are
referenced as `/static/images/...`. Lint rules in `.markdownlint.json`
(line length, tabs, and inline HTML are allowed).

## Code style

Formatting is [oxfmt](https://oxc.rs/docs/guide/usage/formatter) (Prettier-
compatible), configured in `.oxfmtrc.json`: **tabs**, single quotes, trailing
commas, no bracket spacing (`{foo}`), 80-column width. The `.hbs` templates are
ignored (oxfmt's Handlebars parser rejects tempura's `{{#expect}}`), as are
`package.json` and `package-lock.json` (npm rewrites them with spaces). Linting
is [oxlint](https://oxc.rs/docs/guide/usage/linter), configured in
`.oxlintrc.json`. Run `npm run format` and `npm run lint` before committing. Imports use the `{named}` style seen throughout; relative
imports into `site/` and `dist/` from the SW code are intentional.

## Gotchas

- `dist/` and `node_modules/` are gitignored; never commit build output.
- Use the `cf` CLI (`npx cf ...`), not `wrangler`, for dev and deploy commands:
  the project is configured by `cloudflare.config.ts`, and there is no
  `wrangler.toml`. Wrangler stays installed only because `cf` uses it to build.
  Pick the Worker with `--mode staging|production`; with no mode, it's
  `cf-worker-dev`. `cf` writes its build output and types to `.cloudflare/`
  (gitignored).
  `npm run publish` runs `npm run build` before `cf deploy` because `cf deploy`
  checks that `dist/` exists before it runs the build command, so it fails on a
  fresh checkout (`cf dev` builds first and doesn't need this).
- Changing `HASH_CHARS` in `src/shared/constants.ts` affects both the build's
  hashing and the SW's hashed-URL detection — keep them in agreement (they
  share the constant).
- The browser SW uses stale-while-revalidate for JSON and broadcasts updates;
  `src/window/end.ts` reloads the page when a `.json` update arrives.
- `cf-sw.ts` stubs `self.location` because Workbox expects it in a SW context,
  and passes Workbox a small `WorkerFetchEvent` (request, env, `waitUntil`
  forwarded to `ctx.waitUntil`) in place of a real `FetchEvent`.
- Templates use tempura: `{{#expect ...}}` declares inputs, `{{{ }}}` is raw
  output, `{{ }}` is escaped, and expressions are plain JavaScript.
