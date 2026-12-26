import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { StarResult } from '../../../shared/historyTypes';

const { showStarNotice, star } = vi.hoisted(() => ({
    showStarNotice: vi.fn<(message: string) => void>(),
    star: vi.fn<(file: string, code: string) => Promise<StarResult>>(),
}));
vi.mock('../../electronAPI', () => ({ default: { history: { star } } }));
vi.mock('../starNoticeStore', () => ({ showStarNotice }));

import { starPatch } from '../starPatch';

beforeEach(() => {
    vi.resetAllMocks();
});

const NEWER = /newer edits/;

describe('starPatch', () => {
    test.each<[StarResult['star'], boolean, RegExp | null, RegExp | null]>([
        // What starred, newer edits, said after the command, said after a save.
        ['set', false, /^Starred$/, null],
        ['set', true, NEWER, NEWER],
        ['waiting', false, /once it plays/, /once it plays/],
        ['waiting', true, NEWER, NEWER],
        ['none', false, /hasn't played/, null],
    ])('%s, newer edits: %s', async (starred, unplayed, command, save) => {
        star.mockResolvedValue({ star: starred, unplayed });
        for (const [saved, said] of [
            [false, command],
            [true, save],
        ] as const) {
            showStarNotice.mockClear();
            await starPatch('/ws/a.sl', 'code', saved);
            expect(showStarNotice.mock.calls).toEqual(
                said ? [[expect.stringMatching(said)]] : [],
            );
        }
        expect(star).toHaveBeenCalledWith('/ws/a.sl', 'code');
    });

    test('says when the star could not be added', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        star.mockRejectedValue(new Error('disk full'));
        await starPatch('untitled-1', 'code', true);
        expect(showStarNotice).toHaveBeenCalledWith(
            expect.stringContaining("Couldn't"),
        );
    });

    test('stars nothing for a file that is no patch', async () => {
        await starPatch('/app/keybindings.json', '[]', true);
        expect(star).not.toHaveBeenCalled();
    });
});
