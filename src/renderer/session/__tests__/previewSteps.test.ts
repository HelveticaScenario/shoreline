// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock(import('../../../lang/statementRecovery'), async (importOriginal) => {
    const original = await importOriginal();
    return {
        ...original,
        parseRecovering: (source) => {
            read(source.length);
            return original.parseRecovering(source);
        },
        parseStrictly: (source) => {
            read(source.length);
            return original.parseStrictly(source);
        },
    };
});

import { extractControls } from '@shoreline/lang';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';
import { computeSemanticControlCommit } from '../../../shared/controlCommit';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import type { SliderView } from '../../app/controlBinding';
import { previewSessionSlider } from '../../app/hooks/sliderPreviewWrite';
import {
    previewSemanticIntent,
    setSessionEditorBinding,
    syncLocalPreviewToYjs,
} from '../sessionEditorBinding';
import { inSession } from './bindingHarness';

const SONG = `$setMainGain(2)
const cut = $slider('cut', '440hz', '20hz', '20000hz')
fx: $bus().track({ gain: 5 })
bass: $saw('c2').lpf(cut).eq({ sections: [{ type: 'peak', freq: '1000hz' }, { freq: 100, gain: $sine(1) }] }).track({ gain: 3, sends: fx })
lead: $saw($keyframes([0, [1, 0.5], [2, 0.75, 1], 3]))
pad: $noise('white')
`;

const EDITOR = 'main.sl';
type Session = Awaited<ReturnType<typeof inSession>>;
let session: Session;
let songs = 0;
/** The song, as text that no other test has read. */
let patch = SONG;

beforeEach(async () => {
    songs += 1;
    patch = `${SONG}// song ${songs}\n`;
    session = await inSession(patch);
    setSessionEditorBinding(session.binding);
});
afterEach(() => setSessionEditorBinding(null));

const text = () => session.model.getValue();

const slider = (value: number): SemanticControlIntent => ({
    bufferPath: EDITOR,
    group: ['cut'],
    kind: 'slider',
    label: 'cut',
    value,
});
const mixer = (
    trackKey: string,
    action: Extract<SemanticControlIntent, { kind: 'mixer' }>['action'],
    main?: boolean,
): SemanticControlIntent => ({
    action,
    bufferPath: EDITOR,
    kind: 'mixer',
    main,
    trackKey,
});
const eq = (
    ...fields: [number, 'freq' | 'gain', string][]
): SemanticControlIntent => ({
    anchorRelPos: [1],
    bufferPath: EDITOR,
    kind: 'eq',
    ops: fields.map(([index, field, value]) => ({
        field,
        index,
        kind: 'set',
        value: { quoted: value.endsWith('hz'), text: value },
    })),
    target: { count: 2, list: null, listCount: 0 },
});
type KeyframesIntent = Extract<SemanticControlIntent, { kind: 'keyframes' }>;
const keyframes = (...ops: KeyframesIntent['ops']): SemanticControlIntent => ({
    anchorRelPos: [2],
    bufferPath: EDITOR,
    expectedCount: 4,
    kind: 'keyframes',
    ops,
});
const at = (
    index: number,
    field: 'position' | 'value',
    number: string,
): KeyframesIntent['ops'][number] => ({
    field,
    index,
    kind: 'setLiteral',
    text: number,
});
const curve = (
    index: number,
    ...numbers: string[]
): KeyframesIntent['ops'][number] => ({
    kind: 'structural',
    op: { index, kind: 'curve', numbers: numbers.length > 0 ? numbers : null },
});

const anchorOf = ({ kind }: SemanticControlIntent, source: string) =>
    kind === 'eq'
        ? source.indexOf('eq({')
        : kind === 'keyframes'
          ? source.indexOf('$keyframes')
          : undefined;

const step = (intent: SemanticControlIntent, owner?: string) =>
    previewSemanticIntent(EDITOR, intent, {
        owner,
        resolvedAnchor: anchorOf(intent, text()),
        style: CODE_STYLE,
    });

/** How many times `run` reads the whole patch. */
function patchReads(run: () => void): number {
    read.mockClear();
    run();
    return read.mock.calls.filter(([length]) => length > SONG.length / 2)
        .length;
}

/** Each control, at the values of two steps of its drag. */
const DRAGS: Record<string, (value: number) => SemanticControlIntent> = {
    'a bus fader': (value) => mixer('fx', { type: 'gain', value }),
    'a curve': (value) => keyframes(curve(2, `${value}`)),
    'a curve and its keyframe': (value) =>
        keyframes(at(1, 'value', `${value}`), curve(1, `${value}`, '0.5')),
    'a fader with no option yet': (value) =>
        mixer('pad', { type: 'gain', value }),
    'a keyframe': (value) =>
        keyframes(at(1, 'value', `-${value}`), at(1, 'position', `0.${value}`)),
    'a keyframe with no position yet': (value) =>
        keyframes(at(0, 'position', `0.0${value}`)),
    'a send at full level': (value) =>
        mixer('bass', { target: 'fx', type: 'send', value }),
    'a slider': slider,
    'an EQ handle': (value) =>
        eq([0, 'freq', `${value}00hz`], [0, 'gain', `-${value}.5`]),
    'an EQ handle with a cabled gain': (value) =>
        eq([1, 'freq', `${value}00`], [1, 'gain', `${value}`]),
    'the main fader': (value) => mixer('main', { type: 'gain', value }, true),
};

describe.each(Object.entries(DRAGS))('previewing a drag of %s', (_, move) => {
    it('reads the patch on its first step only', () => {
        expect(patchReads(() => step(move(1)))).toBeGreaterThan(0);
        expect(
            patchReads(() => {
                for (const value of [2, 3, 3, 1, 4]) {
                    expect(step(move(value))).toBe(true);
                }
            }),
        ).toBe(0);
        const { nextSource } = computeSemanticControlCommit(patch, move(4), {
            resolvedAnchor: anchorOf(move(4), patch),
            style: CODE_STYLE,
        });
        expect(text()).toBe(nextSource);
        // The doc takes the drag once it lands, as one step to undo.
        expect(session.hostText()).toBe(patch);
        syncLocalPreviewToYjs(EDITOR);
        expect(session.hostText()).toBe(nextSource);
        session.binding.undo(EDITOR);
        expect(session.hostText()).toBe(patch);
        expect(text()).toBe(patch);
    });
});

it("reads the patch once for a drag of this peer's own slider", () => {
    const [found] = extractControls(patch).sliders;
    const cut = { ...found, moduleId: null } as SliderView;
    const drag = (value: number) =>
        previewSessionSlider(cut, [cut], value, EDITOR);
    drag(1);
    expect(patchReads(() => [2, -1, 3].forEach(drag))).toBe(0);
    expect(text()).toBe(
        computeSemanticControlCommit(patch, slider(3)).nextSource,
    );
});

it('controls that several peers drag at once keep out of the way of each other', () => {
    const moves = Object.values(DRAGS);
    let expected = patch;
    const show = (intent: SemanticControlIntent, owner: string) => {
        const { nextSource = expected } = computeSemanticControlCommit(
            expected,
            intent,
            { resolvedAnchor: anchorOf(intent, expected), style: CODE_STYLE },
        );
        expected = nextSource;
        step(intent, owner);
        expect(text()).toBe(expected);
    };
    for (const value of [1, 2, 25, 3, 0, 4]) {
        moves.forEach((move, i) => show(move(value), `peer-${i}`));
    }
    moves.forEach((_, i) => session.binding.revertPreview(EDITOR, `peer-${i}`));
    expect(text()).toBe(patch);
});

it('a drag finds its literal again once other text has changed', () => {
    step(slider(1));
    const typed = '// the filter\n';
    session.type(0, typed);
    const reads = patchReads(() => step(slider(0)));
    expect(reads).toBeGreaterThan(0);
    expect(text()).toBe(
        typed + computeSemanticControlCommit(patch, slider(0)).nextSource,
    );
    // A name the user gives another slider is no longer this one's.
    const renamed = text().replace("'cut'", "'res'");
    session.type(text().indexOf("'cut'"), "'res'", 5);
    expect(step(slider(2))).toBe(false);
    expect(text()).toBe(renamed);
});
