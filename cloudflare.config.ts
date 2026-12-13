import {bindings, defineConfig} from 'cf/config';

// Select a Worker with `cf dev --mode <mode>` / `cf deploy --mode <mode>`.
// With no mode, the dev Worker is used.
const WORKER_NAMES: Record<string, string> = {
	production: 'cf-worker',
	staging: 'cf-worker-staging',
};

export default defineConfig((ctx) => ({
	worker: {
		name: WORKER_NAMES[ctx.mode] ?? 'cf-worker-dev',
		compatibilityDate: '2022-07-26',
		entrypoint: './dist/cf-sw.js',
		workersDev: true,
		// Static assets in dist/ are served directly by Cloudflare. Requests for
		// the home page and for posts run the Worker first, so it can render their
		// HTML. Files listed in dist/.assetsignore (written by the build) aren't
		// uploaded.
		assets: {
			runWorkerFirst: ['/', '/*.html'],
		},
		env: {
			ASSETS: bindings.assets(),
		},
	},
}));
