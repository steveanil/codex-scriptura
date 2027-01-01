/**
 * Exclusive Web Locks for a Node that has none (before 24): one holder for a
 * name at a time, the others in the order they asked, and a wait that its
 * signal can end.
 */
export function webLocks(): Pick<LockManager, 'request' | 'query'> {
    const held = new Set<string>();
    const queue: Array<{ name: string; start: () => void }> = [];
    const next = (name: string) => {
        const i = held.has(name) ? -1 : queue.findIndex((w) => w.name === name);
        if (i === -1) return;
        held.add(name);
        queue.splice(i, 1)[0].start();
    };
    const request = (name: string, options: LockOptions | LockGrantedCallback<unknown>, callback?: LockGrantedCallback<unknown>) => new Promise<unknown>((resolve, reject) => {
        const [run, signal] = typeof options === 'function' ? [options, undefined] : [callback!, options.signal];
        if (signal?.aborted) return reject(signal.reason);
        const giveUp = () => {
            queue.splice(queue.indexOf(turn), 1);
            reject(signal!.reason);
        };
        const turn = {
            name,
            start: () => {
                signal?.removeEventListener('abort', giveUp);
                Promise.resolve({ name, mode: 'exclusive' as const }).then(run)
                    .finally(() => { held.delete(name); next(name); })
                    .then(resolve, reject);
            },
        };
        signal?.addEventListener('abort', giveUp);
        queue.push(turn);
        next(name);
    });
    return {
        request: request as LockManager['request'],
        query: async () => ({ held: [...held].map((name) => ({ name })), pending: queue.map(({ name }) => ({ name })) }),
    };
}
