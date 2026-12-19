import { describe, expect, it } from 'vitest';
import { RemotePlaybackQueue } from '../remotePlaybackQueue';

/** Resolves once every queued step has run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

describe('session playback commands', () => {
    it('applies every command of a burst in order behind a path opening', async () => {
        const queue = new RemotePlaybackQueue();
        const applied: string[] = [];
        const opening = deferred();
        queue.push(
            () => opening.promise,
            () => applied.push('last'),
        );
        queue.push(
            () => null,
            () => applied.push('ana'),
        );
        queue.push(
            () => null,
            () => applied.push('bo'),
        );
        await settle();
        expect(applied).toEqual([]);
        opening.resolve();
        await settle();
        expect(applied).toEqual(['last', 'ana', 'bo']);
    });

    it('applies a command whose path failed to open', async () => {
        const queue = new RemotePlaybackQueue();
        const applied: string[] = [];
        queue.push(
            () => Promise.reject(new Error('gone')),
            () => applied.push('run'),
        );
        await settle();
        expect(applied).toEqual(['run']);
    });

    it('drops the commands queued before a reset', async () => {
        const queue = new RemotePlaybackQueue();
        const applied: string[] = [];
        const opening = deferred();
        queue.push(
            () => opening.promise,
            () => applied.push('old'),
        );
        queue.push(
            () => null,
            () => applied.push('old too'),
        );
        queue.reset();
        queue.push(
            () => null,
            () => applied.push('new'),
        );
        opening.resolve();
        await settle();
        expect(applied).toEqual(['new']);
    });
});
