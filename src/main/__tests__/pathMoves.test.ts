import { expect, test } from 'vitest';
import { PathMoves } from '../pathMoves';
import { remapPath } from '../session/sessionPathMaps';

/** A task that ends when told to. */
function held() {
    let end!: () => void;
    let fail!: (error: Error) => void;
    const done = new Promise<void>((resolve, reject) => {
        end = resolve;
        fail = reject;
    });
    return { done, end, fail };
}

test('a save asked for during a move goes where the file ends up', async () => {
    const paths = new PathMoves(remapPath);
    const copying = held();
    const moved = paths.move('songs', 'lib/songs', () => copying.done);
    const written: string[] = [];
    const inside = paths.write('songs/a.sl', (file) => written.push(file));
    await paths.write('other.sl', (file) => written.push(file));
    expect(written).toEqual(['other.sl']);
    copying.end();
    await Promise.all([moved, inside]);
    expect(written).toEqual(['other.sl', 'lib/songs/a.sl']);
});

test('a save during a move that fails keeps its path', async () => {
    const paths = new PathMoves(remapPath);
    const copying = held();
    const moved = paths.move('songs', 'lib/songs', () => copying.done);
    const inside = paths.write('songs/a.sl', (file) => file);
    copying.fail(new Error('disk full'));
    await expect(moved).rejects.toThrow('disk full');
    await expect(inside).resolves.toBe('songs/a.sl');
});

test('a move waits for the saves already writing its files', async () => {
    const paths = new PathMoves(remapPath);
    const writing = held();
    const order: string[] = [];
    const saved = paths
        .write('songs/a.sl', () => writing.done)
        .then(() => order.push('saved'));
    const moved = paths.move('songs', 'lib', async () => order.push('moved'));
    await Promise.resolve();
    writing.end();
    await Promise.all([saved, moved]);
    expect(order).toEqual(['saved', 'moved']);
});
