import type { ControlBinding } from '../app/controlBinding';
import type { SongSlotSpan } from './SongSlotZones';

type Bound = ControlBinding & { callStart: number };

/**
 * `views` with each control inside one of `spans`, the slots the song plays
 * as it wrote them, marked as the song's: not live, since what plays there
 * is the song's text and not the buffer's.
 */
export function withSongOwnedControls<
    V extends { sliders: Bound[]; buttons: Bound[] },
>(views: V, spans: readonly SongSlotSpan[]): V {
    if (spans.length === 0) {
        return views;
    }
    const owned = <C extends Bound>(control: C): C =>
        spans.some(
            ({ end, start }) =>
                start <= control.callStart && control.callStart < end,
        )
            ? { ...control, moduleId: null, songOwned: true, synced: false }
            : control;
    return {
        ...views,
        buttons: views.buttons.map(owned),
        sliders: views.sliders.map(owned),
    };
}
