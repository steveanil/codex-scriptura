// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import StudyRail from './StudyRail.svelte';
import { StudyRailState, type RailTab } from '$lib/stores/studyRail.svelte';

afterEach(cleanup);

const content = createRawSnippet((tab: () => RailTab) => ({
    render: () => `<div data-testid="panel">${tab().id}</div>`,
}));

function mount(rail: StudyRailState, extra: Record<string, unknown> = {}) {
    return render(StudyRail, {
        rail,
        width: 360,
        onResize: vi.fn(),
        entities: { count: 3, says: '3 people, places and events in this chapter' },
        onOpenEntities: vi.fn(),
        onOpenAnnotations: vi.fn(),
        content,
        ...extra,
    });
}

describe('StudyRail', () => {
    it('shows the documented empty state and offers Who\'s here and Annotations', async () => {
        const rail = new StudyRailState();
        rail.toggle();
        const onOpenEntities = vi.fn();
        const onOpenAnnotations = vi.fn();
        const { getByText, getByRole } = mount(rail, { onOpenEntities, onOpenAnnotations });
        expect(getByText(/Nothing open yet/)).toBeTruthy();
        expect(getByText('Word lookup')).toBeTruthy();
        expect(getByText('Lineage')).toBeTruthy();
        await fireEvent.click(getByRole('button', { name: /Who's here/ }));
        expect(onOpenEntities).toHaveBeenCalled();
        await fireEvent.click(getByRole('button', { name: /Annotations/ }));
        expect(onOpenAnnotations).toHaveBeenCalled();
    });

    it('disables Who\'s here when the chapter has no entities', () => {
        const rail = new StudyRailState();
        rail.toggle();
        const { getByRole } = mount(rail, { entities: { count: 0, says: 'No people, places or events recorded for this chapter' } });
        expect((getByRole('button', { name: /Who's here/ }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('renders the active tab in the header with its qualifier and no strip for one tab', () => {
        const rail = new StudyRailState();
        rail.show({ id: 'entity:x', kind: 'entity', title: 'Abraham', qualifier: 'Person' });
        const { getByRole, queryByRole, getByText, getByTestId } = mount(rail);
        expect(getByRole('heading', { name: 'Abraham' })).toBeTruthy();
        expect(getByText('Person')).toBeTruthy();
        expect(queryByRole('tablist')).toBeNull();
        expect(getByTestId('panel').textContent).toBe('entity:x');
    });

    it('shows a tab strip with badges once two panels are resident and switches on click', async () => {
        const rail = new StudyRailState();
        rail.show({ id: 'entities', kind: 'entities', title: "Who's here", badge: 7 });
        rail.show({ id: 'lineage', kind: 'lineage', title: 'Lineage' });
        const { getAllByRole, getByText, getByTestId } = mount(rail);
        const tabs = getAllByRole('tab');
        expect(tabs).toHaveLength(2);
        expect(getByText('7')).toBeTruthy();
        expect(tabs[1].getAttribute('aria-selected')).toBe('true');
        await fireEvent.click(tabs[0]);
        expect(rail.activeId).toBe('entities');
        expect(getByTestId('panel').textContent).toBe('entities');
    });

    it('the header close button closes the active tab; the menu closes all', async () => {
        const rail = new StudyRailState();
        rail.show({ id: 'a', kind: 'lookup', title: 'grace' });
        rail.show({ id: 'b', kind: 'lookup', title: 'mercy' });
        const { getByRole } = mount(rail);
        await fireEvent.click(getByRole('button', { name: 'Close mercy' }));
        expect(rail.tabs.map((t) => t.id)).toEqual(['a']);
        expect(rail.activeId).toBe('a');
        await fireEvent.click(getByRole('button', { name: 'Rail options' }));
        await fireEvent.click(getByRole('menuitem', { name: 'Close all tabs' }));
        expect(rail.tabs).toEqual([]);
        expect(rail.open).toBe(false);
    });

    it('offers Commentary in the empty state and the overflow menu when the host has a commentary section (issue #366)', async () => {
        const rail = new StudyRailState();
        rail.open = true;
        const onOpenCommentary = vi.fn(() => rail.show({ id: 'commentary', kind: 'commentary', title: 'Commentary', qualifier: 'John 1' }));
        const { getByText, queryByText, getByTitle } = mount(rail, { onOpenCommentary });
        await fireEvent.click(getByText('Commentary'));
        expect(onOpenCommentary).toHaveBeenCalledOnce();
        expect(rail.active?.kind).toBe('commentary');
        // Once the tab is resident the menu does not offer to open it again
        await fireEvent.click(getByTitle('Rail options'));
        expect(queryByText('Open commentary')).toBeNull();
    });

    describe('the grip of the phone sheet (#592)', () => {
        function grip() {
            const rail = new StudyRailState();
            rail.show({ id: 'commentary', kind: 'commentary', title: 'Commentary' });
            const { getByRole } = mount(rail);
            const button = getByRole('button', { name: 'Study rail at full height' });
            // jsdom has no pointer capture
            button.setPointerCapture = vi.fn();
            const drag = async (dy: number, pointerType: string) => {
                await fireEvent(button, new PointerEvent('pointerdown', { bubbles: true, pointerType, clientY: 400 }));
                await fireEvent(button, new PointerEvent('pointerup', { bubbles: true, pointerType, clientY: 400 + dy }));
            };
            return { button, drag, full: () => button.getAttribute('aria-expanded') };
        }

        it('is moved by a plain click, says which stop it is at, and keeps its name', async () => {
            const { button, full } = grip();
            expect(full()).toBe('false');
            await fireEvent.click(button);
            expect(full()).toBe('true');
            expect(button.getAttribute('aria-label')).toBe('Study rail at full height');
            await fireEvent.click(button);
            expect(full()).toBe('false');
        });

        it('a mouse drag moves it once: the click it ends in does not take it back, and the next click counts', async () => {
            const { button, drag, full } = grip();
            await drag(-120, 'mouse');
            expect(full()).toBe('true');
            await fireEvent.click(button, { detail: 1 });
            expect(full()).toBe('true');
            await fireEvent.click(button, { detail: 1 });
            expect(full()).toBe('false');
        });

        it('a press that moves less than 40px is a press for a mouse, a pen and a finger alike', async () => {
            for (const [pointerType, dy] of [['mouse', -6], ['mouse', -39], ['pen', -20], ['touch', -8]] as const) {
                const { button, drag, full } = grip();
                await drag(dy, pointerType);
                expect(full()).toBe('false');
                await fireEvent.click(button, { detail: 1 });
                expect(full(), `${pointerType} ${dy}px`).toBe('true');
                cleanup();
            }
            const { button, drag, full } = grip();
            await drag(-40, 'mouse');
            expect(full()).toBe('true');
            await fireEvent.click(button, { detail: 1 });
            expect(full()).toBe('true');
        });

        it('a key press after a drag that ended in no click still counts', async () => {
            for (const pointerType of ['touch', 'mouse', 'pen']) {
                const { button, drag, full } = grip();
                await drag(-120, pointerType);
                expect(full()).toBe('true');
                await fireEvent.click(button, { detail: 0 });
                expect(full()).toBe('false');
                cleanup();
            }
        });
    });

    it('Escape in the options menu gives the focus back to its button', async () => {
        const rail = new StudyRailState();
        rail.show({ id: 'lineage', kind: 'lineage', title: 'Lineage' });
        const { getByRole, queryByRole } = mount(rail);
        const btn = getByRole('button', { name: 'Rail options' });
        await fireEvent.click(btn);
        getByRole('menuitem', { name: 'Close all tabs' }).focus();
        await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(queryByRole('menu')).toBeNull();
        expect(document.activeElement).toBe(btn);
    });
});
