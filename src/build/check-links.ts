import parser from 'node-html-parser';

import {glob, log, readJSON} from './lib.ts';
import type {Post, Site} from '../shared/types.ts';

async function main() {
	const site: Site = await readJSON('site/site.json');
	const files = await glob('dist/static/*/**/*.json');
	for (const file of files) {
		let shouldLog = true;

		const post: Post = await readJSON(file);
		const root = parser.parse(post.content);

		const urls: Set<string> = new Set();
		const hrefEls = root.querySelectorAll('[href]');
		for (const hrefEl of hrefEls) {
			const url = new URL(hrefEl.getAttribute('href'), site.url + site.baseurl);
			if (url.origin !== site.url) {
				urls.add(url.href);
			}
		}
		const srcEls = root.querySelectorAll('[src]');
		for (const srcEl of srcEls) {
			const url = new URL(srcEl.getAttribute('src'), site.url + site.baseurl);
			if (url.origin !== site.url) {
				urls.add(url.href);
			}
		}

		for (const url of urls) {
			try {
				const response = await fetch(url, {
					method: 'HEAD',
					signal: AbortSignal.timeout(30_000),
				});
				if (!response.ok) {
					throw new Error(`HTTP ${response.status}`);
				}
			} catch (error) {
				if (shouldLog) {
					shouldLog = false;
					log(`${file} has broken links:`);
				}
				log(`- ${url} [${error}]`);
			}
		}
	}
}

// @ts-ignore
await main();
