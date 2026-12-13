// Drives the bundled Cloudflare Worker (dist/cf-sw.js) with a fake static
// assets binding backed by dist/, exercising the shared routes and templates.

import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {parse} from 'node-html-parser';

import {ORIGIN, readDistJSON, workerFetch} from './helpers.ts';
import type {PostJSON, PostSummary} from './helpers.ts';

const assetManifest: Record<string, string> = await readDistJSON(
	'asset-manifest.json',
);
const {posts}: {posts: Array<PostSummary>} = await readDistJSON(
	'static/collections.json',
);

function assertPageShell(body: string) {
	assert.match(body, /^<!DOCTYPE html>/);
	assert.match(body, /<\/html>\s*$/);
	const document = parse(body);
	assert.equal(
		document.querySelector('link[rel=stylesheet]')?.getAttribute('href'),
		assetManifest['styles.css'],
	);
	assert.ok(body.includes(assetManifest['end.js']), 'end.js is not referenced');
	return document;
}

describe('/', () => {
	test('renders the index of posts', async () => {
		const {assets, body, response} = await workerFetch('/');

		assert.equal(response.status, 200);
		assert.equal(response.headers.get('content-type'), 'text/html');
		assert.deepEqual(assets.requests, [`${ORIGIN}/static/collections.json`]);

		const document = assertPageShell(body);
		assert.ok(document.querySelector('header h1'), 'home has no <h1>');
		const links = document
			.querySelectorAll('.post-list a.post-link')
			.map((a) => ({href: a.getAttribute('href'), title: a.text}));
		assert.deepEqual(
			links,
			posts.map(({url, title}) => ({href: url, title})),
		);
		assert.ok(body.includes(assetManifest['index.js']));
	});
});

describe('/*.html', () => {
	for (const post of posts) {
		test(post.url, async () => {
			const {assets, body, response} = await workerFetch(post.url);
			const json: PostJSON = await readDistJSON(
				`static${post.url.replace(/\.html$/, '.json')}`,
			);

			assert.equal(response.status, 200);
			assert.equal(response.headers.get('content-type'), 'text/html');
			assert.deepEqual(assets.requests, [
				`${ORIGIN}/static${post.url.replace(/\.html$/, '.json')}`,
			]);

			const document = assertPageShell(body);
			assert.equal(document.querySelector('.post-header')?.text, post.title);
			assert.equal(document.querySelector('.post-meta')?.text, post.date);
			assert.ok(body.includes(json.content), 'post content is missing');
			assert.ok(body.includes(assetManifest['page.js']));

			// Posts can embed their own <script>s, so skip those in #content.
			const scripts = document
				.querySelectorAll('script[src]')
				.filter((script) => !script.closest('#content'))
				.map((script) => script.getAttribute('src'));
			assert.deepEqual(
				scripts,
				(json.page.scripts ?? []).map((name) => assetManifest[name]),
			);
		});
	}

	test('renders the error template for a missing post', async () => {
		const {body} = await workerFetch('/2000/01/01/does-not-exist.html');

		const document = assertPageShell(body);
		assert.equal(
			document.querySelector('main h2')?.text,
			'Unable to display page',
		);
		assert.equal(
			document.querySelector('main p code')?.text,
			'/static/2000/01/01/does-not-exist.json',
		);
	});
});

describe('other requests', () => {
	test('are served from static assets', async () => {
		const {assets, body, response} = await workerFetch(
			'/static/collections.json',
		);

		assert.equal(response.status, 200);
		assert.deepEqual(assets.requests, [`${ORIGIN}/static/collections.json`]);
		assert.deepEqual(JSON.parse(body).posts, posts);
	});

	test('pass through static asset 404s', async () => {
		const {response} = await workerFetch('/static/missing.png');
		assert.equal(response.status, 404);
	});
});
