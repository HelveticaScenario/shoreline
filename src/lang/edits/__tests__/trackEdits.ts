import {
    applyEdit,
    computeTrackOptionEdit,
    computeTrackSendEdit,
    isTrackStatement,
    parseShoreline,
    type SourceEdit,
    type TrackStatement,
} from '@shoreline/lang';
import { CODE_STYLE } from './codeStyle';

export type Prop = 'gain' | 'pan' | 'sends';

export const BUSES = new Set(['a', 'b', 'c']);

export function applied(
    source: string,
    edit: SourceEdit | null,
): string | null {
    return edit && applyEdit(source, edit);
}

/** The offset of the last label in `source` naming track `name`. */
export function trackAnchor(source: string, name: string): number {
    const track = parseShoreline(source).program.body.findLast(
        (st): st is TrackStatement =>
            isTrackStatement(st) && st.name.value === name,
    );
    return track?.label.start ?? -1;
}

/** `source` with `prop` of track `lead` set, or removed when `value` is null. */
export function edited(
    source: string,
    prop: Prop,
    value: number | null,
): string | null {
    const anchor = trackAnchor(source, 'lead');
    return applied(
        source,
        prop === 'sends'
            ? computeTrackSendEdit(
                  source,
                  anchor,
                  'lead',
                  'a',
                  value,
                  false,
                  BUSES,
                  CODE_STYLE,
              )
            : computeTrackOptionEdit(
                  source,
                  anchor,
                  'lead',
                  prop,
                  value,
                  false,
                  CODE_STYLE,
              ),
    );
}

export const PROPS = ['gain', 'pan', 'sends'] as const;
