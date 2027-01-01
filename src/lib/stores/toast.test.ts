import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastState } from './toast.svelte';

describe('ToastState', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('shows a toast and auto-dismisses it', () => {
        const t = new ToastState();
        t.show('Copied');
        expect(t.items.map((x) => x.message)).toEqual(['Copied']);
        vi.advanceTimersByTime(3999);
        expect(t.items).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(t.items).toHaveLength(0);
    });

    it('gives a toast with an action twice the time', () => {
        const t = new ToastState();
        t.show('Note deleted', { action: { label: 'Undo', run: () => {} } });
        vi.advanceTimersByTime(7999);
        expect(t.items).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(t.items).toHaveLength(0);
    });

    it('one that stays is not taken away by time or by newer ones, only by the reader', () => {
        const t = new ToastState();
        const id = t.show('All notes deleted', { action: { label: 'Undo', run: () => {} }, stays: true });
        for (const m of ['1', '2', '3', '4']) t.show(m);
        expect(t.items.map((x) => x.message)).toEqual(['All notes deleted', '3', '4']);
        t.hold(id);
        t.release(id);
        vi.advanceTimersByTime(24 * 3600 * 1000);
        expect(t.items.map((x) => x.message)).toEqual(['All notes deleted']);
        t.dismiss(id);
        expect(t.items).toEqual([]);
    });

    it('an action that fails says so and can be tried again, as often as it takes', async () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        const t = new ToastState();
        const run = vi.fn(async () => {}).mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full'));
        await t.act(t.show('2 notes deleted', { action: { label: 'Undo', run } }));
        const shown = () => t.items.map((x) => [x.message, x.action?.label]);
        expect(shown()).toEqual([['2 notes deleted, and Undo failed', 'Try again']]);
        vi.advanceTimersByTime(24 * 3600 * 1000);
        await t.act(t.items[0].id);
        expect(shown()).toEqual([['2 notes deleted, and Undo failed', 'Try again']]);
        await t.act(t.items[0].id);
        expect(shown()).toEqual([]);
        expect(run).toHaveBeenCalledTimes(3);
        logged.mockRestore();
    });

    it('does not take away the toast a reader is on, by time or by newer ones, and gives it its time again afterwards', () => {
        const t = new ToastState();
        const id = t.show('Copied');
        t.hold(id);
        for (const m of ['1', '2', '3']) t.show(m);
        vi.advanceTimersByTime(60_000);
        expect(t.items.map((x) => x.message)).toEqual(['Copied']);
        t.release(id);
        vi.advanceTimersByTime(3999);
        expect(t.items).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(t.items).toHaveLength(0);
    });

    it('act runs the action once and removes the toast', async () => {
        const t = new ToastState();
        const run = vi.fn();
        const id = t.show('Note deleted', { action: { label: 'Undo', run } });
        await t.act(id);
        await t.act(id); // gone - must not run again
        expect(run).toHaveBeenCalledTimes(1);
        expect(t.items).toHaveLength(0);
    });

    it('dismiss cancels the timer so a reused id cannot be dismissed twice', () => {
        const t = new ToastState();
        const id = t.show('a');
        t.dismiss(id);
        t.show('b');
        vi.advanceTimersByTime(4000 - 1);
        // 'a' timer was cleared; only 'b' is pending and still visible
        expect(t.items.map((x) => x.message)).toEqual(['b']);
    });

    it('drops the oldest toast beyond the visible cap', () => {
        const t = new ToastState();
        for (const m of ['1', '2', '3', '4']) t.show(m);
        expect(t.items.map((x) => x.message)).toEqual(['2', '3', '4']);
    });
});
