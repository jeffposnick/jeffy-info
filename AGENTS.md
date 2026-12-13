# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

The source and build pipeline for the blog at https://jeffy.info ("thirty-four").
It is an **isomorphic service worker rendering** site: the same routing and
templating code runs in two places:

1. **Cloudflare Worker** (`src/service-worker/cf-sw.ts`) — renders HTML at the
   edge, reading static JSON/assets from Workers KV via
   `@cloudflare/kv-asset-handler`.
2. **Browser service worker** (`src/service-worker/service-worker.ts`) — once
   installed, renders the same HTML locally from cached JSON using Workbox.

Both entry points call `registerRoutes(loadStatic)` from
`src/service-worker/shared/common.ts`; they differ only in how `loadStatic`
fetches a resource. Keep shared logic in `shared/` so the two stay in sync.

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
  build/main.ts                Build entry point (`pnpm run build`)
  build/lib.ts                 Build helpers: markdown, RSS, esbuild, hashing
  build/check-links.ts         External link checker over built post JSON
  service-worker/              Worker + browser SW entry points (see above)
    shared/common.ts           Route definitions (`/`, `/*.html`, default)
    shared/templates.ts        Imports the .hbs templates (compiled by tempura's esbuild plugin)
    shared/revisionedAssetsPlugin.ts  Workbox plugin that evicts old hashed assets
    shared/URLPatternMatcher.ts       URLPattern -> Workbox route matcher
  window/*.ts                  Page-side scripts, each bundled to dist/static/<name>.js
  shared/                      Types and constants shared by all contexts
static/                        Images, web app manifest, logo; copied to dist/static
wrangler.toml                  Cloudflare Worker config (staging / production envs)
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

Templates reference assets through `assetManifest['<name>.js']`, never by a
literal path. A new window script is picked up automatically: add
`src/window/foo.ts`, then reference `assetManifest['foo.js']` (or list
`foo.js` under a post's `scripts:` front matter).

## Commands

The package manager is **pnpm** 10 (lockfile `pnpm-lock.yaml`). Don't use
npm or yarn, and don't commit a `package-lock.json`. pnpm is deliberately
**not** pinned with a `packageManager` field: Cloudflare Pages picks pnpm from
the lockfile and uses the pnpm bundled in its build image. (A `packageManager`
field makes Pages fetch pnpm through corepack instead, which has broken the
build before.) Node **is** pinned in `.nvmrc` (Node 22), which Pages reads;
`volta` in `package.json` mirrors it for local use. Keep the two in sync.

```sh
pnpm install --frozen-lockfile
pnpm run build         # produce dist/
pnpm run check-links   # HEAD-request external links in built posts (needs network; run after build)
pnpm run format        # prettier --write over site/, src/, static/
pnpm run dev           # wrangler dev against the staging env (needs Cloudflare auth)
pnpm run stage         # publish to staging (needs Cloudflare auth)
```

Always spell out `pnpm run publish`: bare `pnpm publish` is pnpm's built-in
registry publish command, not this repo's Cloudflare deploy script. Only
packages listed in `pnpm.onlyBuiltDependencies` (currently `esbuild`) may run
install scripts; add to that list if a new dependency needs one.

`ENVIRONMENT_NAME=staging` disables minification and sets the browser SW's
`process.env.NODE_ENV` to `development` (verbose Workbox logging).

There is no test suite, no CI config, and no `tsconfig.json`/type-check step;
TypeScript is run via `tsm` and bundled by esbuild (which strips types without
checking them). Verify changes with `pnpm run build` and, for runtime behavior,
`pnpm run dev`. Do not run `publish`/`stage` unless explicitly asked — they
deploy to Cloudflare.

## Writing posts

Create `site/posts/YYYY/MM/DD/<slug>.md`:

```markdown
---
title: Post title
excerpt: One-line summary shown on the index and in RSS.
tags:
  - post
scripts:        # optional: window bundles to load on this page
  - mastodon.js
---

Body in markdown. Raw HTML is allowed.
```

Markdown is rendered by markdown-it with heading anchors and highlight.js
(use fenced blocks with a language). Images go in `static/images/` and are
referenced as `/static/images/...`. Lint rules in `.markdownlint.json`
(line length, tabs, and inline HTML are allowed).

## Code style

Prettier config lives in `package.json`: **tabs**, single quotes, trailing
commas, no bracket spacing (`{foo}`), 80-column width. Run `pnpm run format`
before committing. Imports use the `{named}` style seen throughout; relative
imports into `site/` and `dist/` from the SW code are intentional.

## Gotchas

- `dist/` and `node_modules/` are gitignored; never commit build output.
- Changing `HASH_CHARS` in `src/shared/constants.ts` affects both the build's
  hashing and the SW's hashed-URL detection — keep them in agreement (they
  share the constant).
- The browser SW uses stale-while-revalidate for JSON and broadcasts updates;
  `src/window/end.ts` reloads the page when a `.json` update arrives.
- `cf-sw.ts` stubs `self.location` because Workbox expects it in a SW context.
- Templates use tempura: `{{#expect ...}}` declares inputs, `{{{ }}}` is raw
  output, `{{ }}` is escaped, and expressions are plain JavaScript.
