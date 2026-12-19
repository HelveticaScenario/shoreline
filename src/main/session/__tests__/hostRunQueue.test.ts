import { describe, expect, it } from 'vitest';
import { RunQueue } from '../hostRunQueue';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the session run queue', () => {
    it('starts each run once the one before it finishes', async () => {
        const queue = new RunQueue();
        const { run: first } = queue.enqueue('ana', 'song.sl');
        const { run: second } = queue.enqueue('bo', 'song.sl');
        const started: string[] = [];
        void first.turn.then(() => started.push('ana'));
        void second.turn.then(() => started.push('bo'));
        await tick();
        expect(started).toEqual(['ana']);
        queue.finish(first);
        await tick();
        expect(started).toEqual(['ana', 'bo']);
    });

    it("supersedes only the sender's own earlier runs", async () => {
        const queue = new RunQueue();
        const { run: ana } = queue.enqueue('ana', 'song.sl');
        await ana.turn;
        const { run: bo } = queue.enqueue('bo', 'song.sl');
        const { run: anaAgain, supersededRunning } = queue.enqueue(
            'ana',
            'song.sl',
        );
        expect(supersededRunning).toBe(true);
        expect(ana.superseded).toBe(true);
        expect(bo.superseded).toBe(false);
        expect(anaAgain.superseded).toBe(false);
    });

    it('supersedes the runs of a renamed buffer, and all at a stop', async () => {
        const queue = new RunQueue();
        const { run: song } = queue.enqueue('ana', 'dir/song.sl');
        await song.turn;
        const { run: other } = queue.enqueue('bo', 'other.sl');
        expect(queue.supersedeUnder('dir')).toBe(true);
        expect(song.superseded).toBe(true);
        expect(other.superseded).toBe(false);
        expect(queue.supersedeAll()).toBe(false);
        expect(other.superseded).toBe(true);
    });
});
