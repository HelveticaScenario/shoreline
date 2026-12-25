import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';

import { checkLiteralDrag, DRAG_STEPS } from '../../app/__tests__/dragChecks';
import { format } from '../../app/__tests__/realTextModel';
import { formatDsl } from '../../../lsp/__tests__/formatDsl';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { mixerOn, OTHER_SOURCE, track } from './mixerHarness';

const SOURCE = `lead: $sine('c4')
    .track({ gain: 5, pan: 1, sends: [fx, 2] })
fx: $bus()
$setMainGain(2)
`;
const outputs = () => [
    track('lead', {
        fromTrack: true,
        sends: [
            { bus: 'fx', locked: false, moduleId: 'send-lead-fx', value: 2 },
        ],
    }),
    track('fx', { isBus: true }),
    track('__main__', { main: true, sourceLocation: undefined }),
];

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

describe('a literal drag', () => {
    /** The gain a fader holds after step `i`, 3 dB down each step. */
    const GAINS = ['4.75', '4.5', '4.25', '4', '3.75'];
    const fader = (key: string, from: string, to: (gain: string) => string) => {
        const mixer = mixerOn(SOURCE, outputs());
        checkLiteralDrag(
            mixer,
            (i) => {
                mixer.mixer.gain.change(key, -3 * (i + 1), false);
                frames.next();
            },
            (i) => SOURCE.replace(from, to(GAINS[i])),
            () => mixer.mixer.gain.commit(key, false),
        );
    };

    test('on a fader moves only its gain', () => {
        fader('lead', 'gain: 5', (gain) => `gain: ${gain}`);
    });

    test('on the main fader moves only $setMainGain', () => {
        fader('__main__', 'Gain(2)', (gain) => `Gain(${gain})`);
    });

    test.each([
        ['pan', 'pan: 1', (value: number) => `pan: ${value}`, -2],
        ['send:fx', '[fx, 2]', (value: number) => `[fx, ${value}]`, 0.5],
    ] as const)('on %s moves only its value', (id, from, to, start) => {
        const { mixer, ...document } = mixerOn(SOURCE, outputs());
        const valueAt = (i: number) => start + i / 4;
        checkLiteralDrag(
            document,
            (i) => {
                mixer.knobs.change('lead', id, valueAt(i), false);
                frames.next();
            },
            (i) => SOURCE.replace(from, to(valueAt(i))),
            () =>
                mixer.knobs.commit('lead', id, valueAt(DRAG_STEPS - 1), false),
        );
        expect(format).not.toHaveBeenCalled();
    });

    test.each([
        ['pan', 'pan: 1', 'pan: width'],
        ['send:fx', '[fx, 2]', "[fx, $sine('1hz')]"],
    ] as const)('on %s leaves a value the code computes', (id, from, to) => {
        const source = SOURCE.replace(from, to);
        const { mixer, text } = mixerOn(source, outputs());
        for (const value of [1, 2, 3]) {
            mixer.knobs.change('lead', id, value, false);
            frames.next();
        }
        mixer.knobs.commit('lead', id, 3, false);
        expect(text()).toBe(source);
    });
});

describe('a drag that passes the value the code holds', () => {
    const drag = (
        { mixer }: ReturnType<typeof mixerOn>,
        id: 'pan' | 'send:fx',
        levels: number[],
        codeOnly = false,
    ) => {
        for (const level of levels) {
            mixer.knobs.change('lead', id, level, codeOnly);
            frames.next();
        }
        mixer.knobs.commit('lead', id, levels.at(-1)!, codeOnly);
    };

    test.each([
        ['send:fx', [2, 2, 3.5, 4], '[fx, 2]', '[fx, 4]'],
        ['pan', [1, 1, 2, 3], 'pan: 1', 'pan: 3'],
    ] as const)('on %s goes on to the next ones', (id, levels, from, to) => {
        const harness = mixerOn(SOURCE, outputs());
        drag(harness, id, [...levels]);
        expect(harness.text()).toBe(SOURCE.replace(from, to));
        expect(format).not.toHaveBeenCalled();
        harness.undo();
        expect(harness.text()).toBe(SOURCE);
    });

    test('on a send goes on from a level set in the code alone', () => {
        const harness = mixerOn(SOURCE, outputs());
        drag(harness, 'send:fx', [3], true);
        drag(harness, 'send:fx', [3, 3.5, 4]);
        expect(harness.text()).toBe(SOURCE.replace('[fx, 2]', '[fx, 4]'));
    });

    test('on a send written at full level by its name goes on', () => {
        const source = SOURCE.replace('[fx, 2]', 'fx');
        const harness = mixerOn(source, outputs());
        harness.mixer.knobs.change('lead', 'send:fx', 4.95, false);
        drag(harness, 'send:fx', [5, 4, 3, 2]);
        expect(harness.text()).toBe(SOURCE);
        harness.undo();
        expect(harness.text()).toBe(source);
    });

    test('and ends on it adds no undo step', () => {
        const harness = mixerOn(SOURCE, outputs());
        drag(harness, 'send:fx', [2]);
        expect(harness.text()).toBe(SOURCE);
        harness.type(0, '/');
        harness.undo();
        expect(harness.text()).toBe(SOURCE);
    });
});

describe('a drag that adds its option', () => {
    const BARE =
        "lead: $saw('c2').lpf('800hz').hpf('80hz').amp(4).delay(0.25).clip(3)\n";
    const ADDED = BARE.replace('\n', '.track({ gain: 4 })\n');
    /** The document as Format Document prints it. */
    const formatted = (model: editor.ITextModel) =>
        formatDsl(model.getValue()).then((text) => [
            { range: model.getFullModelRange(), text },
        ]);
    const drag = () => {
        const harness = mixerOn(BARE, [track('lead')]);
        for (const db of [-3, -6, -12]) {
            harness.mixer.gain.change('lead', db, false);
            frames.next();
        }
        expect(format).not.toHaveBeenCalled();
        harness.mixer.gain.commit('lead', false);
        return harness;
    };

    test('is formatted within its one undo step', async () => {
        format.mockImplementation(formatted);
        const { text, undo } = drag();
        const printed = await formatDsl(ADDED);
        expect(printed).not.toBe(ADDED);
        await vi.waitFor(() => expect(text()).toBe(printed));
        undo();
        expect(text()).toBe(BARE);
    });
});

test('a mute click is one undo step', () => {
    const { mixer, text, type, undo } = mixerOn(SOURCE, outputs());
    type(SOURCE.length, '//');
    mixer.tracks.toggle('lead', 'mute', false);
    expect(text()).toBe(`_${SOURCE}//`);
    type(text().length, 'x');
    undo();
    undo();
    expect(text()).toBe(`${SOURCE}//`);
});

test('a drag goes on in its own buffer once the editor shows another', () => {
    const { mixer, other, showOther, text } = mixerOn(SOURCE, outputs());
    mixer.knobs.change('lead', 'pan', 2, false);
    frames.next();
    showOther();
    mixer.knobs.change('lead', 'pan', 3, false);
    frames.next();
    mixer.knobs.commit('lead', 'pan', 3, false);
    expect(text()).toBe(SOURCE.replace('pan: 1', 'pan: 3'));
    expect(other.text()).toBe(OTHER_SOURCE);
});
