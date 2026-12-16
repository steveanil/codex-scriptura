// Stands in for SvelteKit's `$app/state` in component tests; tests that care mock it.
export const page = {
    get url(): URL {
        return new URL(globalThis.location?.href ?? 'http://localhost/');
    },
};
