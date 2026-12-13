import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {Feed} from 'feed';
import {minify} from 'csso';
import {esbuild as tempura} from 'tempura/plugins';
import esbuild from 'esbuild';
import MarkdownIt from 'markdown-it';
import mdAnchor from 'markdown-it-anchor';
import mdHighlight from 'markdown-it-highlightjs';
import path from 'node:path';
import {parse as parseYAML} from 'yaml';

import type {Page, Post, RSSItem, Site} from '../shared/types.ts';
import {HASH_CHARS} from '../shared/constants.ts';

export const BROWSER_SW = 'service-worker';
export const BUILD_DIR = 'dist';
export const CF_SW = 'cf-sw';
export const PAGES_DIR = 'site/posts';
export const STATIC_DIR = 'static';
export const SW_SRC_DIR = 'src/service-worker';
export const WINDOW_SRC_DIR = 'src/window';

const SITE_JSON = path.join('site', 'site.json');

const md = new MarkdownIt({
	html: true,
})
	.use(mdAnchor, {
		permalink: mdAnchor.permalink.headerLink(),
	})
	.use(mdHighlight, {
		auto: false,
		code: false,
	});

const frontMatterRegexp = /^---\r?\n([\s\S]*?)^---\r?\n/m;
const dateRegexp = /(?<year>\d{4})\/(?<month>\d{2})\/(?<day>\d{2})/;

const assetManifest: Record<string, string> = {};

export function log(...data: Array<unknown>): void {
	const time = new Date().toTimeString().slice(0, 8);
	console.log(`[${time}] `, ...data);
}

// Returns the paths matching the glob patterns, in a stable order.
export async function glob(patterns: string | Array<string>) {
	return (await Array.fromAsync(fs.glob(patterns))).sort();
}

export async function readJSON(file: string) {
	return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function writeJSON(file: string, data: unknown): Promise<void> {
	await fs.writeFile(file, JSON.stringify(data) + '\n');
}

export async function clean(): Promise<void> {
	await fs.rm(BUILD_DIR, {force: true, recursive: true});
	await fs.mkdir(BUILD_DIR);
}

export async function copyStatic(): Promise<void> {
	await fs.cp(STATIC_DIR, path.join(BUILD_DIR, STATIC_DIR), {recursive: true});
}

export function postToJSONFileName(file: string): string {
	const {dir, name} = path.parse(file);
	const jsonDir = path.relative(PAGES_DIR, dir);
	return path.join(BUILD_DIR, STATIC_DIR, jsonDir, `${name}.json`);
}

export function jsonFilenameToURL(file: string): string {
	const {dir, name} = path.parse(file);
	const relativeDir = path.relative(path.join(BUILD_DIR, STATIC_DIR), dir);
	return `/${relativeDir}/${name}.html`;
}

function parseDateFromFilename(file: string): string {
	const result = dateRegexp.exec(file);
	if (result && result.groups) {
		return `${result.groups.year}-${result.groups.month}-${result.groups.day}`;
	} else {
		throw new Error(`Unable to parse date from ${file}`);
	}
}

export async function processMarkdown(file: string) {
	const rawContents = await fs.readFile(file, {encoding: 'utf8'});
	const match = frontMatterRegexp.exec(rawContents);
	if (match?.index !== 0) {
		throw new Error(`Unable to parse front matter from ${file}`);
	}
	const data: Page = parseYAML(match[1]) ?? {};
	const html = md.render(rawContents.slice(match[0].length));

	const jsonFile = postToJSONFileName(file);

	data.date = parseDateFromFilename(jsonFile);
	data.url = jsonFilenameToURL(jsonFile);

	await fs.mkdir(path.dirname(jsonFile), {recursive: true});
	const post: Post = {
		content: html,
		page: data,
	};
	await writeJSON(jsonFile, post);

	return {data, html, jsonFile};
}

export function sortPosts(posts: Array<RSSItem>) {
	posts.sort((a, b) => b.date.localeCompare(a.date));
}

export async function writeCollections(posts: Array<RSSItem>): Promise<void> {
	const file = path.join(BUILD_DIR, STATIC_DIR, 'collections.json');
	await writeJSON(file, {
		// Remove the html field, which was used for the RSS feed, before we
		// serialize it.
		posts: posts.map((post) => {
			// @ts-ignore
			delete post.html;
			return post;
		}),
	});
}

export async function bundleSWJS(file: string): Promise<string> {
	const {name} = path.parse(file);
	const outfile = path.join(BUILD_DIR, `${name}.js`);

	await esbuild.build({
		outfile,
		bundle: true,
		define: {
			'process.env.NODE_ENV':
				process.env.ENVIRONMENT_NAME === 'staging' && name === 'service-worker'
					? `"development"`
					: `"production"`,
		},
		entryPoints: [file],
		// The Cloudflare Worker is an ES module; the browser SW is a classic script.
		format: name === CF_SW ? 'esm' : 'iife',
		minify: process.env.ENVIRONMENT_NAME === 'staging' ? false : true,
		plugins: [tempura.transform()],
	});

	return outfile;
}

// Files in BUILD_DIR that are build inputs for the Worker, and shouldn't be
// uploaded as publicly served static assets.
export async function writeAssetsIgnore(): Promise<string> {
	const assetsIgnoreFile = path.join(BUILD_DIR, '.assetsignore');
	await fs.writeFile(
		assetsIgnoreFile,
		[`${CF_SW}.js`, 'asset-manifest.json'].join('\n') + '\n',
	);
	return assetsIgnoreFile;
}

export async function bundleWindowJS(file: string): Promise<string> {
	const {name} = path.parse(file);
	const basename = `${name}.js`;
	const outfile = path.join(BUILD_DIR, STATIC_DIR, basename);

	await esbuild.build({
		outfile,
		bundle: true,
		entryPoints: [file],
		format: 'esm',
		minify: process.env.ENVIRONMENT_NAME === 'staging' ? false : true,
	});

	return outfile;
}

export async function getHash(pathToFile: string): Promise<string> {
	const contents = await fs.readFile(pathToFile);

	const hash = createHash('sha256');
	hash.update(contents);
	return hash.digest('base64url').toString().substring(0, HASH_CHARS);
}

export function getHashedFilename(pathToFile: string, hash: string) {
	const {dir, base} = path.parse(pathToFile);
	return path.format({dir, base: `${hash}~${base}`});
}

export async function generateRSS(posts: Array<RSSItem>): Promise<string> {
	const site: Site = await readJSON(SITE_JSON);

	const feed = new Feed({
		author: {
			name: site.author,
			email: site.email,
		},
		copyright: 'Creative Commons Attribution 4.0 International License',
		description: site.description,
		favicon: `${site.url}${site.logo}`,
		id: site.url,
		image: `${site.url}${site.logo}`,
		language: 'en',
		link: site.url,
		title: site.title,
	});

	for (const post of posts) {
		feed.addItem({
			title: post.title,
			// The id (RSS guid) stays relative so that existing subscribers don't
			// see every post as new; feed requires the link to be absolute.
			id: post.url,
			link: new URL(post.url, site.url).href,
			description: post.excerpt,
			date: new Date(post.date),
			content: post.html,
			author: [
				{
					name: site.author,
					email: site.email,
				},
			],
		});
	}

	const file = path.join(BUILD_DIR, site.rssFeed);
	await fs.writeFile(file, feed.rss2());

	return file;
}

export async function minifyCSS(file: string): Promise<string> {
	const basename = path.basename(file);
	const outfile = path.join(BUILD_DIR, STATIC_DIR, basename);
	const rawCSS = await fs.readFile(file, 'utf-8');
	const minifiedCSS = minify(rawCSS).css;
	await fs.writeFile(outfile, minifiedCSS);

	return outfile;
}

export async function hashFiles(files: Array<string>): Promise<void> {
	for (const file of files) {
		const basename = path.basename(file);
		const hash = await getHash(file);
		const hashedFilename = getHashedFilename(file, hash);
		await fs.rename(file, hashedFilename);
		assetManifest[basename] = '/' + path.relative(BUILD_DIR, hashedFilename);
	}
}

export async function writeManifest(): Promise<string> {
	const outfile = path.join(BUILD_DIR, 'asset-manifest.json');
	await writeJSON(outfile, assetManifest);

	return outfile;
}
