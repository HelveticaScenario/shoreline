/**
 * The editor's own parses read inline bindings: controls in a binding are
 * found, and source edits around a binding keep its `:=`.
 */
import { describe, expect, test } from 'vitest';

import {
    isTrackStatement,
    parseShoreline,
    type TrackStatement,
} from '@shoreline/lang';
import { extractControls } from '../extractControls';
import { syntaxErrors } from '../syntaxCheck';
import {
    computeTrackOptionEdit,
    computeTrackStateEdit,
} from '../trackSourceEdit';

const applied = (
    source: string,
    edit: { start: number; end: number; text: string } | null,
) => edit && source.slice(0, edit.start) + edit.text + source.slice(edit.end);

describe('inline bindings in editor parses', () => {
    const source =
        "bass: $saw(n: Pattern := $('c2')).amp(f := $slider('f', 1, 0, 5))";

    test('a binding parses cleanly and reads as the patch writes it', () => {
        expect(syntaxErrors(source)).toEqual([]);
        const parsed = parseShoreline(source, { recover: true });
        const stmt = parsed.program.body[0] as TrackStatement;
        expect(isTrackStatement(stmt)).toBe(true);
        expect(source.slice(stmt.body.start, stmt.body.end)).toBe(
            source.slice(6),
        );
    });

    test('a control bound by `:=` is found where it is written', () => {
        const [slider] = extractControls(source).sliders;
        expect(slider).toMatchObject({ label: 'f', value: 1 });
        expect(slider.callStart).toBe(source.indexOf('$slider'));
    });

    test('a track edit keeps the bindings in its signal', () => {
        expect(
            applied(
                source,
                computeTrackStateEdit(source, 0, 'bass', {
                    mute: true,
                    solo: false,
                }),
            ),
        ).toBe(`_${source}`);
        expect(
            applied(
                source,
                computeTrackOptionEdit(source, 0, 'bass', 'gain', 2, false),
            ),
        ).toBe(`${source}.track({ gain: 2 })`);
    });
});
