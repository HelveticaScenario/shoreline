import { expect, test } from 'vitest';
import { MovedAwayError, PathMoves } from '../pathMoves';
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

/** Whether a move of `from` to `to` starts while `songs` moves to
 *  `lib/songs`, and how it ends once that move has `ended`. */
async function during(from: string, to: string, ended: 'end' | 'fail' = 'end') {
    const paths = new PathMoves(remapPath);
    const copying = held();
    const first = paths
        .move('songs', 'lib/songs', () => copying.done)
        .catch(() => {});
    let ran = false;
    const second = paths
        .move(from, to, async () => {
            ran = true;
        })
        .then(
            () => 'moved',
            (error) => error,
        );
    await new Promise((resolve) => setTimeout(resolve));
    const waited = !ran;
    copying[ended](new Error('disk full'));
    await first;
    return { ended: await second, ran, waited };
}

test('an entry never moves into or out of a folder that is moving', async () => {
    for (const [from, to] of [
        ['a.sl', 'songs/a.sl'],
        ['songs/a.sl', 'a.sl'],
        ['songs/a.sl', 'songs/b.sl'],
    ]) {
        const { ended, ran } = await during(from, to);
        expect(ended).toBeInstanceOf(MovedAwayError);
        expect(ran).toBe(false);
    }
    expect(await during('a.sl', 'songs/a.sl', 'fail')).toEqual({
        ended: 'moved',
        ran: true,
        waited: true,
    });
});

test('a move waits for one in the same folders, and for no other', async () => {
    const after = { ended: 'moved', ran: true, waited: true };
    expect(await during('lib/songs', 'old')).toEqual(after);
    expect(await during('lib', 'old')).toEqual(after);
    expect(await during('a.sl', 'lib/a.sl')).toEqual({
        ...after,
        waited: false,
    });
});
