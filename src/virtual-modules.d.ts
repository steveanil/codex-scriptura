/** Generated from the dataset registry at build time; see vite-plugins/capability-policy.ts. */
declare module 'virtual:capability-policy' {
    /** Ids of the translations whose Strong's numbers and alignment are withdrawn. */
    export const strongsWithdrawn: readonly string[];
    /** How each tagged translation was tagged, by id (issue #576). */
    export const strongsTagging: Readonly<Record<string, import('@codex-scriptura/core').StrongsTagging>>;
}

/** Generated from the resource and dataset registries at build time; see vite-plugins/resource-catalog.ts. */
declare module 'virtual:resource-catalog' {
    export const resources: readonly import('@codex-scriptura/core').ResourceDescriptor[];
    /** The resource each dataset belongs to, by id. */
    export const resourceOf: Readonly<Record<string, string>>;
}
