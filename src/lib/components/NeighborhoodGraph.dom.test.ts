// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import type { GraphEdge, GraphNode } from '@codex-scriptura/core';

const nodes: GraphNode[] = [
    { id: 'verse:Gen.7.11', type: 'verse', label: 'Gen 7:11' },
    { id: 'verse:Gen.8.13', type: 'verse', label: 'Gen 8:13' },
    { id: 'event:the_flood', type: 'event', label: 'The Flood' },
];
const edges: GraphEdge[] = [
    { id: 'a', source: 'verse:Gen.7.11', target: 'verse:Gen.8.13', category: 'cross-reference', type: 'unclassified', weight: 1 },
    { id: 'b', source: 'verse:Gen.7.11', target: 'event:the_flood', category: 'entity-mention', type: 'event', weight: 1 },
];

vi.mock('$lib/engines/graph', () => ({
    DEFAULT_MAX_NODES: 120,
    getNeighborhood: vi.fn(async () => ({ nodes, edges, truncated: false })),
}));

import NeighborhoodGraph from './NeighborhoodGraph.svelte';

afterEach(cleanup);

async function mount() {
    const onRecenter = vi.fn();
    const result = render(NeighborhoodGraph, {
        seed: 'verse:Gen.7.11',
        onRecenter,
        onOpenVerse: vi.fn(),
        onBack: vi.fn(),
    });
    await waitFor(() => expect(result.getByRole('button', { name: 'Inspect The Flood, Event' })).toBeTruthy());
    return { ...result, onRecenter };
}

describe('NeighborhoodGraph node shapes', () => {
    it("names each node's kind in words, so neither colour nor shape is the only cue", async () => {
        const { container } = await mount();
        const names = [...container.querySelectorAll('svg .node')].map((n) => n.getAttribute('aria-label')).sort();
        expect(names).toEqual(['Inspect Gen 7:11, OT verse', 'Inspect Gen 8:13, OT verse', 'Inspect The Flood, Event']);
    });

    it('draws an OT verse as a circle and an event as a diamond path', async () => {
        const { getByRole } = await mount();
        const verse = getByRole('button', { name: 'Inspect Gen 8:13, OT verse' });
        const event = getByRole('button', { name: 'Inspect The Flood, Event' });
        expect(verse.tagName).toBe('circle');
        expect(verse.classList.contains('node')).toBe(true);
        expect(event.tagName).toBe('path');
        expect(event.classList.contains('node')).toBe(true);
        expect(event.getAttribute('tabindex')).toBe('0');
        expect(event.getAttribute('stroke-linejoin')).toBe('round');
        // Four corners and a close: a square stood on its corner
        expect(event.getAttribute('d')).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ L [\d.]+ [\d.]+ L [\d.]+ [\d.]+ Z$/);
    });

    it('inspects the event diamond on click and on Enter, like a verse circle', async () => {
        const { getByRole, container } = await mount();
        const name = () => container.querySelector('.node-name')?.textContent;
        const sub = () => container.querySelector('.node-sub')?.textContent ?? '';

        await fireEvent.click(getByRole('button', { name: 'Inspect The Flood, Event' }));
        expect(name()).toBe('The Flood');
        expect(sub()).toContain('Event');

        await fireEvent.click(getByRole('button', { name: 'Inspect Gen 8:13, OT verse' }));
        expect(name()).toBe('Gen 8:13');

        await fireEvent.keyDown(getByRole('button', { name: 'Inspect The Flood, Event' }), { key: 'Enter' });
        expect(name()).toBe('The Flood');

        await fireEvent.keyDown(getByRole('button', { name: 'Inspect Gen 8:13, OT verse' }), { key: 'Enter' });
        expect(name()).toBe('Gen 8:13');
    });

    it('marks the inspected node in the side panel with the same shape as in the graph', async () => {
        const { getByRole, container } = await mount();
        const panelDot = () => container.querySelector('.side-panel .node-dot')!;

        await fireEvent.click(getByRole('button', { name: 'Inspect The Flood, Event' }));
        expect(container.querySelector('.node-name')?.textContent).toBe('The Flood');
        expect(panelDot().classList.contains('diamond')).toBe(true);

        await fireEvent.click(getByRole('button', { name: 'Inspect Gen 8:13, OT verse' }));
        expect(container.querySelector('.node-name')?.textContent).toBe('Gen 8:13');
        expect(panelDot().classList.contains('diamond')).toBe(false);
    });

    it("names each node with a word the legend shows", async () => {
        const { container } = await mount();
        const legend = [...container.querySelectorAll('.legend-item')].map((i) => i.textContent?.trim());
        const kinds = [...container.querySelectorAll('svg .node')].map((n) => n.getAttribute('aria-label')!.split(', ').at(-1));
        expect(kinds.length).toBeGreaterThan(0);
        for (const k of kinds) expect(legend).toContain(k);
    });

    it('shows round legend swatches for verses and diamond ones for entities', async () => {
        const { container } = await mount();
        const items = [...container.querySelectorAll('.legend-item')];
        expect(items.map((i) => i.textContent?.trim())).toEqual(['OT verse', 'NT verse', 'Person', 'Place', 'Event']);
        const diamond = items.map((i) => i.querySelector('.dot')!.classList.contains('diamond'));
        expect(diamond).toEqual([false, false, true, true, true]);
    });
});
