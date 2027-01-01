import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { capabilityPolicy } from './vite-plugins/capability-policy';
import { resourceCatalog } from './vite-plugins/resource-catalog';

export default defineConfig({
	plugins: [capabilityPolicy(), resourceCatalog(), sveltekit()],
	server: {
		fs: {
			allow: ['packages']
		}
	}
});
