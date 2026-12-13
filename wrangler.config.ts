import {defineWranglerConfig} from 'wrangler/experimental-config';

// cf uses Wrangler to build this project; these are the build settings.
export default defineWranglerConfig(() => ({
	build: {
		command: 'npm run build',
	},
	assetsDirectory: './dist/',
}));
