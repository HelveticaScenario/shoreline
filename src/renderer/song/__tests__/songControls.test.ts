import { describe, expect, test } from 'vitest';
import type { ControlBinding } from '../../app/controlBinding';
import { withSongOwnedControls } from '../songControls';

type Bound = ControlBinding & { callStart: number };

const control = (callStart: number): Bound =>
    ({
        callStart,
        moduleId: `m${callStart}`,
        synced: true,
    }) as unknown as Bound;

describe('withSongOwnedControls', () => {
    test('marks controls inside the song’s slots as the song’s', () => {
        const views = {
            buttons: [control(30)],
            sliders: [control(5), control(10), control(20)],
        };
        const marked = withSongOwnedControls(views, [
            { end: 20, slot: 'bass', start: 10 },
        ]);
        expect(marked.sliders.map((c) => !!c.songOwned)).toEqual([
            false,
            true,
            false,
        ]);
        expect(marked.sliders[1]).toMatchObject({
            moduleId: null,
            synced: false,
        });
        expect(marked.buttons).toEqual(views.buttons);
    });

    test('leaves the views as they are while the song owns nothing', () => {
        const views = { buttons: [] as Bound[], sliders: [control(5)] };
        expect(withSongOwnedControls(views, [])).toBe(views);
    });
});
