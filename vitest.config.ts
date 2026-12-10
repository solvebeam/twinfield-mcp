import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['src/**'],
			// Starts a stdio server with the login of `npx twf login`.
			exclude: ['src/cli.ts'],
			reporter: ['text-summary', 'html'],
		},
	},
});
