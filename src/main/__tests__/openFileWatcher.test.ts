import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    createOpenFileWatcher,
    type OpenFileWatcher,
} from '../openFileWatcher';

/**
 * The directories that exist, and the watches open on them. The tests deliver
 * each event the watcher hears and run its timers themselves.
 */
const disk = vi.hoisted(() => ({
    dirs: new Set<string>(),
    watches: new Map<
        string,
        {
            listener: (event: string, filename: string | null) => void;
            emit: (event: 'error') => void;
        }
    >(),
}));

vi.mock('fs', async (importOriginal) => {
    const { EventEmitter } = await import('events');
    return {
        ...(await importOriginal<typeof import('fs')>()),
        existsSync: (dir: string) => disk.dirs.has(dir),
        watch: (
            dir: string,
            listener: (event: string, filename: string | null) => void,
        ) => {
            if (!disk.dirs.has(dir)) {
                throw new Error(`ENOENT: ${dir}`);
            }
            const watcher = Object.assign(new EventEmitter(), {
                close: () => disk.watches.delete(dir),
            });
            disk.watches.set(dir, {
                emit: (event) => watcher.emit(event),
                listener,
            });
            return watcher;
        },
    };
});

const dir = path.resolve('/patches');
const file = path.join(dir, 'a.mjs');
let watcher: OpenFileWatcher | null = null;
const onChange = vi.fn<(filePath: string) => void>();

/** Delivers an event for `filename` in `at` to its watch, if one is open. */
function deliver(filename: string | null, at = dir): void {
    disk.watches.get(at)?.listener('change', filename);
}

function watch(files: string[]): OpenFileWatcher {
    watcher = createOpenFileWatcher(onChange);
    watcher.setFiles(files);
    return watcher;
}

beforeEach(() => {
    vi.useFakeTimers();
    disk.dirs = new Set([dir]);
    onChange.mockClear();
});

afterEach(() => {
    watcher?.close();
    watcher = null;
    vi.useRealTimers();
});

describe('createOpenFileWatcher', () => {
    test('reports a write to a watched file', () => {
        watch([file]);
        deliver('a.mjs');
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[file]]);
    });

    test('reports a file that a rename replaces, and nothing for the temp file', () => {
        watch([file]);
        deliver('a.mjs.tmp');
        deliver('a.mjs');
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[file]]);
    });

    test('reports every watched file of a directory for an event with no name', () => {
        const other = path.join(dir, 'b.mjs');
        watch([file, other]);
        deliver(null);
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[file], [other]]);
    });

    test('ignores other files in the directory and files no longer watched', () => {
        watch([file]);
        deliver('other.mjs');
        vi.runOnlyPendingTimers();
        expect(onChange).not.toHaveBeenCalled();

        deliver('a.mjs');
        watcher!.setFiles([]);
        deliver('a.mjs');
        vi.runOnlyPendingTimers();
        expect(onChange).not.toHaveBeenCalled();
        expect(disk.watches.size).toBe(0);
    });

    test('coalesces a burst of writes into one report', () => {
        watch([file]);
        deliver('a.mjs');
        deliver('a.mjs');
        deliver('a.mjs');
        vi.runOnlyPendingTimers();
        expect(onChange).toHaveBeenCalledTimes(1);
    });

    test('resumes after the directory is deleted and recreated', () => {
        watch([file]);
        disk.dirs.delete(dir);
        deliver('a.mjs');
        expect(disk.watches.has(dir)).toBe(false);
        vi.runOnlyPendingTimers();
        expect(onChange).not.toHaveBeenCalled();

        disk.dirs.add(dir);
        vi.runOnlyPendingTimers();
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[file]]);

        // The new directory is watched, not just reported once.
        deliver('a.mjs');
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[file], [file]]);
    });

    test('watches again after its watch fails', () => {
        watch([file]);
        disk.watches.get(dir)!.emit('error');
        expect(disk.watches.has(dir)).toBe(false);
        vi.runOnlyPendingTimers();
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[file]]);
        expect(disk.watches.has(dir)).toBe(true);
    });

    test('starts watching a directory that appears later', () => {
        const later = path.join(dir, 'later');
        const inLater = path.join(later, 'a.mjs');
        watch([inLater]);
        vi.runOnlyPendingTimers();
        expect(disk.watches.has(later)).toBe(false);

        disk.dirs.add(later);
        vi.runOnlyPendingTimers();
        vi.runOnlyPendingTimers();
        expect(onChange.mock.calls).toEqual([[inLater]]);
    });

    test('stops retrying once the file is no longer watched', () => {
        const gone = path.join(dir, 'gone');
        watch([path.join(gone, 'a.mjs')]).setFiles([]);
        disk.dirs.add(gone);
        expect(vi.getTimerCount()).toBe(0);
        expect(disk.watches.size).toBe(0);
        expect(onChange).not.toHaveBeenCalled();
    });
});
