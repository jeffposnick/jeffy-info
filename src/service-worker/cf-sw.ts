import {Router} from 'workbox-routing';

import {registerRoutes, StaticLoader} from './shared/common';

// self.location is referenced a few places in Workbox, but it's not required
// to be set to anything meaningful for this use case.
if (!('location' in self)) {
	Object.defineProperty(self, 'location', {
		configurable: false,
		enumerable: true,
		writable: false,
		value: {
			hostname: 'example.com',
			href: 'https://example.com/',
			origin: 'https://example.com',
		},
	});
}

// Workbox's route handlers expect a FetchEvent. ES module Workers don't have
// one, so this provides the parts Workbox uses (request and waitUntil), along
// with the env needed to reach the static assets binding.
class WorkerFetchEvent {
	constructor(
		readonly request: Request,
		readonly env: Env,
		private readonly ctx: ExecutionContext,
	) {}

	waitUntil(promise: Promise<unknown>) {
		this.ctx.waitUntil(promise);
	}
}

const loadStatic: StaticLoader = (event, urlOverride) => {
	// The shared routes are typed against the browser's FetchEvent; in this
	// Worker, every event they receive is the WorkerFetchEvent created below.
	const {env, request} = event as unknown as WorkerFetchEvent;
	const assetRequest = urlOverride
		? new Request(new URL(urlOverride, request.url), request)
		: request;
	return env.ASSETS.fetch(assetRequest);
};

const router = new Router();
registerRoutes(router, loadStatic);

export default {
	async fetch(request, env, ctx) {
		const event = new WorkerFetchEvent(request, env, ctx);
		const response = router.handleRequest({
			event: event as unknown as FetchEvent,
			request,
		});
		return response ?? env.ASSETS.fetch(request);
	},
} satisfies ExportedHandler<Env>;
