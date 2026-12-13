import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {describe, test} from 'node:test';
import {Script} from 'node:vm';

import {HASH_CHARS} from '../src/shared/constants.ts';
import {
	DIST,
	POSTS_DIR,
	distGlob,
	readDistJSON,
	readDistText,
} from './helpers.ts';
import type {PostJSON, PostSummary} from './helpers.ts';

const site = JSON.parse(
	await fs.readFile(path.join(POSTS_DIR, '..', 'site.json'), 'utf8'),
);
const markdownPosts = (
	await Array.fromAsync(fs.glob('**/*.md', {cwd: POSTS_DIR}))
).sort();
const assetManifest: Record<string, string> = await readDistJSON(
	'asset-manifest.json',
);
const {posts}: {posts: Array<PostSummary>} = await readDistJSON(
	'static/collections.json',
);

describe('asset manifest', () => {
	test('lists every window script and stylesheet', async () => {
		const windowScripts = await Array.fromAsync(
			fs.glob('*.ts', {cwd: path.join(DIST, '..', 'src', 'window')}),
		);
		const expected = [
			...windowScripts.map((file) => file.replace(/\.ts$/, '.js')),
			'styles.css',
		].sort();
		assert.deepEqual(Object.keys(assetManifest).sort(), expected);
	});

	for (const [name, url] of Object.entries(assetManifest)) {
		test(`${name} is hashed by its contents`, async () => {
			const match = new RegExp(
				`^/static/([A-Za-z0-9_-]{${HASH_CHARS}})~${RegExp.escape(name)}$`,
			).exec(url);
			assert.ok(match, `unexpected URL ${url}`);

			const contents = await fs.readFile(path.join(DIST, url));
			const hash = createHash('sha256')
				.update(contents)
				.digest('base64url')
				.substring(0, HASH_CHARS);
			assert.equal(match[1], hash);
		});
	}

	test('leaves no unhashed CSS or JS in dist/static', async () => {
		const files = await distGlob('static/**/*.{css,js}');
		const hashed = new Set(Object.values(assetManifest));
		assert.deepEqual(
			files.filter((file) => !hashed.has(`/${file}`)),
			[],
		);
	});
});

describe('service worker bundles', () => {
	test('cf-sw.js is an ES module with a default export', async () => {
		const source = await readDistText('cf-sw.js');
		assert.match(source, /export\s*\{\s*\w+ as default\s*\}/);
	});

	test('service-worker.js is a classic script', async () => {
		// Parsing as a classic script throws on import/export statements.
		const source = await readDistText('service-worker.js');
		assert.doesNotThrow(() => new Script(source));
	});

	test('.assetsignore keeps Worker build inputs private', async () => {
		const lines = (await readDistText('.assetsignore'))
			.split('\n')
			.filter(Boolean);
		assert.deepEqual(lines.sort(), ['asset-manifest.json', 'cf-sw.js']);
	});
});

describe('post JSON', () => {
	test('one JSON file per markdown post', async () => {
		const jsonFiles = await distGlob('static/[0-9]*/**/*.json');
		assert.deepEqual(
			jsonFiles,
			markdownPosts.map((file) =>
				path.join('static', file.replace(/\.md$/, '.json')),
			),
		);
	});

	for (const file of markdownPosts) {
		test(file, async () => {
			const json: PostJSON = await readDistJSON(
				path.join('static', file.replace(/\.md$/, '.json')),
			);
			const [year, month, day] = file.split(path.sep);

			assert.equal(json.page.date, `${year}-${month}-${day}`);
			assert.equal(json.page.url, `/${file.replace(/\.md$/, '.html')}`);
			assert.ok(json.page.title, 'missing title');
			assert.ok(json.content.trim(), 'empty content');
			assert.doesNotMatch(json.content, /^---$/m, 'front matter leaked');

			for (const script of json.page.scripts ?? []) {
				assert.ok(
					assetManifest[script],
					`script ${script} is not in the asset manifest`,
				);
			}
		});
	}
});

describe('collections.json', () => {
	test('lists every post', () => {
		assert.equal(posts.length, markdownPosts.length);
	});

	test('is sorted newest first', () => {
		const dates = posts.map((post) => post.date);
		assert.deepEqual(dates, dates.toSorted().reverse());
	});

	test('entries are summaries without HTML', () => {
		for (const post of posts) {
			assert.deepEqual(Object.keys(post).sort(), [
				'date',
				'excerpt',
				'title',
				'url',
			]);
		}
	});

	test('entries match their post JSON', async () => {
		for (const post of posts) {
			const json: PostJSON = await readDistJSON(
				`static${post.url.replace(/\.html$/, '.json')}`,
			);
			assert.equal(post.title, json.page.title);
			assert.equal(post.date, json.page.date);
			assert.equal(post.excerpt, json.page.excerpt);
		}
	});
});

describe('RSS feed', async () => {
	const feed = await readDistText(site.rssFeed);
	const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(
		([, item]) => item,
	);

	test('has an item per post, in collection order', () => {
		const guids = items.map(
			(item) => /<guid isPermaLink="false">(.*?)<\/guid>/.exec(item)?.[1],
		);
		assert.deepEqual(
			guids,
			posts.map((post) => post.url),
		);
	});

	test('links are absolute', () => {
		for (const item of items) {
			const link = /<link>(.*?)<\/link>/.exec(item)?.[1];
			assert.ok(link?.startsWith(`${site.url}/`), `bad link ${link}`);
		}
	});

	test('items include the full post content', () => {
		for (const item of items) {
			assert.match(item, /<content:encoded><!\[CDATA\[[\s\S]+?\]\]>/);
		}
	});
});
