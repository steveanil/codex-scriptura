import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { capabilityPolicy } from './vite-plugins/capability-policy';

export default defineConfig({
	plugins: [capabilityPolicy(), sveltekit()],
	server: {
		fs: {
			allow: ['packages']
		}
	}
});
