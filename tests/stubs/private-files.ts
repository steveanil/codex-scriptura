/**
 * The origin private file system as far as the app uses it, in memory. It
 * outlives the database, as the real one does. `fail` lets a test refuse or
 * hold up one operation.
 */
type Operation = 'folder' | 'read' | 'write' | 'remove';

export class PrivateFiles {
    readonly files = new Map<string, string>();
    fail: (operation: Operation, name: string) => unknown = () => undefined;

    /** What `navigator.storage.getDirectory` is to return. */
    getDirectory = async () => {
        await this.fail('folder', '');
        return { getDirectoryHandle: async () => this.#folder() };
    };

    #folder() {
        const { files } = this;
        const missing = () => { throw new DOMException('no such file', 'NotFoundError'); };
        return {
            keys: async function* () { yield* [...files.keys()]; },
            getFileHandle: async (name: string, { create = false } = {}) => {
                if (!files.has(name)) {
                    if (!create) missing();
                    files.set(name, '');
                }
                return {
                    getFile: async () => { await this.fail('read', name); return { text: async () => files.get(name) ?? missing() }; },
                    createWritable: async () => {
                        let text = '';
                        return {
                            write: async (chunk: string) => { await this.fail('write', name); text += chunk; },
                            // Chrome writes beside the file and puts the whole of it in place at the end
                            close: async () => { files.set(name, text); },
                        };
                    },
                };
            },
            removeEntry: async (name: string) => { await this.fail('remove', name); if (!files.delete(name)) missing(); },
        };
    }
}
