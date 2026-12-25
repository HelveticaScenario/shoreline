// @vitest-environment jsdom

import { createElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { StepLocations } from '../../../shared/ipcTypes';
import { mount } from '../../__tests__/mount';
import { highlights } from '../../app/__tests__/textModel';
import { EditorSurface } from '../../session/__tests__/editorSurface';
import { formatPath } from '../monaco/monacoHelpers';

let pattern = {};
vi.mock('../../app/moduleStates', () => ({
    fetchModuleStates: async () => ({ seq: { param_spans: { pattern } } }),
}));

import { useCodeDecorations } from './useCodeDecorations';

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

const BUFFER = 'song.sl';
const surface = new EditorSurface();

/** The run of `$cycle('<notes>')`, every step of which the engine plays. */
function run(notes: string): StepLocations {
    const spans = [
        [0, 2],
        [3, 5],
    ];
    pattern = { all_spans: spans, source: notes, spans };
    const source = `$cycle('${notes}')`;
    return {
        interpolations: {},
        literals: { seq: { pattern: { end: source.length - 1, start: 7 } } },
        source,
    };
}

function Highlighter(
    props: Pick<
        Parameters<typeof useCodeDecorations>[0],
        'highlightedBufferId' | 'stepLocations'
    >,
) {
    useCodeDecorations({ editor: null, monaco: surface.monaco, ...props });
    return null;
}

/** The steps lit once the hook has run with these props and polled. */
async function lit(
    highlightedBufferId: string | null,
    stepLocations: StepLocations,
) {
    mount(createElement(Highlighter, { highlightedBufferId, stepLocations }));
    await vi.advanceTimersByTimeAsync(50);
    return highlights(surface.shown!.model).map(([, text]) => text);
}

test('the steps of the playing buffer light up, in each run of it', async () => {
    const first = run('c2 e2');
    surface.show(formatPath(BUFFER), first.source);
    expect(await lit(BUFFER, first)).toEqual(['c2', 'e2']);
    surface.shown!.type(11, 'g2', 13);
    expect(await lit(BUFFER, first)).toEqual(['c2']);
    const second = run('c2 g2');
    expect(await lit(BUFFER, second)).toEqual(['c2', 'g2']);
    expect(await lit(null, second)).toEqual([]);
});
