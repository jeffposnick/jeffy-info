// Helpers for tests that run against the build output in dist/. Run
// `npm run build` first (`npm test` does this via its pretest script).

import fs from 'node:fs/promises';
import path from 'node:path';

export const DIST = path.resolve(import.meta.dirname, '..', 'dist');
export const POSTS_DIR = path.resolve(
	import.meta.dirname,
	'..',
	'site',
	'posts',
);
export const ORIGIN = 'https://example.com';

export interface PostSummary {
	date: string;
	excerpt: string;
	title: string;
	url: string;
}

export interface PostJSON {
	content: string;
	page: {
		date: string;
		excerpt?: string;
		scripts?: Array<string>;
		tags?: Array<string>;
		title: string;
		url: string;
	};
}

export async function readDistJSON<T = any>(file: string): Promise<T> {
	return JSON.parse(await fs.readFile(path.join(DIST, file), 'utf8'));
}

export async function readDistText(file: string): Promise<string> {
	return fs.readFile(path.join(DIST, file), 'utf8');
}

export async function distGlob(pattern: string): Promise<Array<string>> {
	return (await Array.fromAsync(fs.glob(pattern, {cwd: DIST}))).sort();
}

const CONTENT_TYPES: Record<string, string> = {
	'.css': 'text/css',
	'.js': 'text/javascript',
	'.json': 'application/json',
	'.png': 'image/png',
	'.xml': 'application/xml',
};

// A stand-in for the Workers Static Assets binding: serves files from dist/,
// except those listed in dist/.assetsignore, and records each request URL.
export async function createAssetsBinding() {
	const ignored = new Set(
		(await readDistText('.assetsignore')).split('\n').filter(Boolean),
	);
	const requests: Array<string> = [];

	return {
		requests,
		async fetch(request: Request): Promise<Response> {
			requests.push(request.url);
			const {pathname} = new URL(request.url);
			const relative = decodeURIComponent(pathname).replace(/^\/+/, '');
			const file = path.join(DIST, relative);
			if (
				!relative ||
				ignored.has(relative) ||
				!file.startsWith(DIST + path.sep)
			) {
				return new Response('Not found', {status: 404});
			}
			try {
				const body = await fs.readFile(file);
				const type =
					CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream';
				return new Response(body, {headers: {'content-type': type}});
			} catch {
				return new Response('Not found', {status: 404});
			}
		},
	};
}

interface Worker {
	fetch(request: Request, env: unknown, ctx: unknown): Promise<Response>;
}

// Imports dist/cf-sw.js. Workbox expects a service worker global scope, so
// `self` has to exist before the bundle is evaluated.
export async function loadWorker(): Promise<Worker> {
	(globalThis as any).self ??= globalThis;
	const module = await import(path.join(DIST, 'cf-sw.js'));
	return module.default;
}

export async function workerFetch(urlPath: string, init?: RequestInit) {
	const worker = await loadWorker();
	const assets = await createAssetsBinding();
	const pending: Array<Promise<unknown>> = [];
	const ctx = {
		waitUntil(promise: Promise<unknown>) {
			pending.push(promise);
		},
		passThroughOnException() {},
	};
	const response = await worker.fetch(
		new Request(new URL(urlPath, ORIGIN), init),
		{ASSETS: assets},
		ctx,
	);
	const body = await response.text();
	await Promise.all(pending);
	return {assets, body, response};
}
