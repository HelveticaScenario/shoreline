import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import '../../app/__tests__/realTextModel';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { applyRemoteCodePreview } from '../../app/remoteControlPreview';
import { eqOn } from '../../eq/__tests__/eqHarness';
import { changeSection } from '../../eq/eqPanelOps';
import type { SessionControlApplyEvent } from '../../../shared/sessionTypes';
import { applySliderChange } from '../../app/sliderChange';
import {
    positionToVolts,
    sliderPositionCount,
} from '../../app/sliderPositions';
import { EditGesture } from '../../app/editGesture';
import { extractControls, isIncomplete } from '@shoreline/lang';
import { msSinceLiteralWrite } from '../literalRooms';
import { getSessionBridgeState, setSessionSnapshot } from '../sessionBridge';
import { setSessionEditorBinding } from '../sessionEditorBinding';
import { bindingOver } from './bindingHarness';
import { boundTextModel } from './boundTextModel';
import { CODE_STYLE } from './peerApp';

/** Characters line 1 of `model` is drawn with. */
function drawnWidth(model: editor.ITextModel): number {
    const blanks = model
        .getLineDecorations(1)
        .map(({ options }) => options.after?.content.length ?? 0);
    return model.getLineLength(1) + blanks.reduce((a, b) => a + b, 0);
}

const roomsOf = (model: editor.ITextModel) =>
    model.getAllDecorations().filter(({ options }) => options.after);

/** Drags slider `label` of `model` over its whole range; the widths drawn. */
function dragAcross(
    model: editor.ITextModel,
    label: string,
    gesture: EditGesture,
): Set<number> {
    const slider = extractControls(model.getValue()).sliders.find(
        (s) => s.label === label,
    );
    if (!slider || isIncomplete(slider)) {
        throw new Error(`no slider ${label}`);
    }
    const widths = new Set<number>();
    for (let i = 0; i <= sliderPositionCount(slider); i++) {
        applySliderChange(
            slider,
            [slider],
            positionToVolts(i, slider),
            null,
            gesture,
            async () => {},
        );
        widths.add(drawnWidth(model));
    }
    return widths;
}

describe('a slider drag', () => {
    it.each([
        ['numbers of either sign', "$sine($slider('x', 0.5, -2, 12)).lpf(2)"],
        ['frequencies', "$sine($slider('x', '440hz', '20hz', '12000hz'))"],
        ['notes', "$sine($slider('x', 'c4', 'c-1', 'c5')).lpf(2)"],
    ])('holds the code after it still over %s', (_name, source) => {
        const { model } = boundTextModel(source);
        const gesture = new EditGesture(model);
        expect(dragAcross(model, 'x', gesture).size).toBe(1);
        gesture.end();
        expect(roomsOf(model)).toEqual([]);
        expect(drawnWidth(model)).toBe(model.getLineLength(1));
    });

    it('leaves the literal and its undo step alone', () => {
        const source = "$slider('x', 0.5, 0, 5)";
        const { model, text, undo } = boundTextModel(source);
        const gesture = new EditGesture(model);
        dragAcross(model, 'x', gesture);
        gesture.end();
        expect(text()).toBe("$slider('x', 5, 0, 5)");
        undo();
        expect(text()).toBe(source);
    });

    it('holds still beside another slider on its line', () => {
        const { model } = boundTextModel(
            "$slider('a', 1, 0, 5).amp($slider('b', 2, -1, 1000))",
        );
        for (const label of ['b', 'a']) {
            const gesture = new EditGesture(model);
            expect(dragAcross(model, label, gesture).size).toBe(1);
            gesture.end();
        }
        expect(roomsOf(model)).toEqual([]);
    });
});

describe('a note range of any size', () => {
    /** Writes `text` over the `c4` of a slider reaching up to `max`. */
    const widthTo = (max: string, text: string) => {
        const { model } = boundTextModel(`$slider('x', 'c4', 'c-1', '${max}')`);
        const gesture = new EditGesture(model);
        gesture.writeLiterals([{ key: 'x', text: () => text }], (source) => {
            const start = source.indexOf("'c4'");
            return new Map([['x', { end: start + 4, start }]]);
        });
        const blanks = drawnWidth(model) - model.getLineLength(1);
        gesture.end();
        return text.length + blanks;
    };

    it.each([
        ['c10', "'a#-1'"],
        ['c11', "'a#10'"],
        ['c999999', "'a#999998'"],
    ])('has room for the longest name up to %s', (max, longest) => {
        expect(widthTo(max, "'d4'")).toBe(longest.length);
    });

    it.each([`c${'9'.repeat(25)}`, `c${'9'.repeat(400)}`])(
        'past counting has room for what is written',
        (max) => {
            expect(widthTo(max, "'d#4'")).toBe("'d#4'".length);
        },
    );
});

describe('the room of another control', () => {
    const write = (gesture: EditGesture, text: string) =>
        gesture.writeLiterals([{ key: 'gain', text: () => text }], (source) => {
            const start = source.indexOf('5');
            return new Map([['gain', { end: start + 1, start }]]);
        });

    it('stays as wide as the widest value so far', () => {
        const { model } = boundTextModel('a.track({ gain: 5 })');
        const gesture = new EditGesture(model);
        const widths = ['4.973', '4.9', '5', '-4'].map((text) => {
            write(gesture, text);
            return drawnWidth(model);
        });
        expect(new Set(widths).size).toBe(1);
        gesture.end();
        expect(roomsOf(model)).toEqual([]);
    });

    it('is not made for code that is no literal', () => {
        const { model } = boundTextModel('a.track({ gain: 5 })');
        const gesture = new EditGesture(model);
        gesture.write({ end: 1, start: 0, text: 'a.pan(1)' });
        expect(roomsOf(model)).toEqual([]);
        expect(msSinceLiteralWrite(model)).toBeNull();
        gesture.end();
    });
});

describe("a peer's drag", () => {
    const setup = () => {
        const { model, type } = boundTextModel("$slider('x', 0.5, -2, 12)");
        const binding = bindingOver({ main: model as never });
        binding.attachModel('main', model as never);
        const show = (was: string, text: string) => {
            const start = model.getValue().indexOf(was);
            binding.applyCodePreviewEdits(
                'main',
                [{ end: start + was.length, start, text }],
                { owner: 'slider:x' },
            );
        };
        return { binding, model, show, type };
    };

    it('holds the code still until its lock is released', () => {
        const { binding, model, show } = setup();
        show('0.5', '-1.234');
        const width = drawnWidth(model);
        show('-1.234', '3');
        expect(drawnWidth(model)).toBe(width);
        // This user's own gesture ending leaves the peer's room.
        binding.syncLocalPreviewToYjs('main');
        expect(roomsOf(model)).toHaveLength(1);
        binding.revertPreview('main', 'slider:x');
        expect(roomsOf(model)).toEqual([]);
    });

    it('counts as a literal write until something else is typed', () => {
        const { model, show, type } = setup();
        expect(msSinceLiteralWrite(model)).toBeNull();
        show('0.5', '3');
        expect(msSinceLiteralWrite(model)).toBeLessThan(1000);
        type(0, ' ');
        expect(msSinceLiteralWrite(model)).toBeNull();
    });
});

describe("a peer's EQ drag", () => {
    const SOURCE =
        "bass: $eq($saw('c2'), { sections: [{ freq: '1000hz', gain: 3 }] })";
    const PATH = '/workspace/song.sl';
    const solo = getSessionBridgeState().snapshot;

    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        setSessionEditorBinding(null);
        setSessionSnapshot(solo);
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    /** The events a peer's drag of the gain through `gains` sends. */
    const eventsOf = (gains: readonly number[]) => {
        const sent: SessionControlApplyEvent[] = [];
        const frames = stubFrames();
        vi.stubGlobal('window', {
            electronAPI: {
                session: {
                    commitControl: async () => ({ applied: true }),
                    sendLiveControl: async (event: SessionControlApplyEvent) =>
                        void sent.push(event),
                    setControlLock: async () => {},
                },
                synthesizer: { commitLiveControl: async () => {} },
            },
        });
        setSessionSnapshot({
            ...solo,
            role: 'host',
            selfId: 'peer-1',
            status: 'connected',
            workspaceRoot: '/workspace',
        });
        const { ctx, panel } = eqOn(
            SOURCE,
            { sections: [{ freq: '1000hz', gain: 3 }] },
            `file://${PATH}.mts`,
        );
        for (const gainDb of gains) {
            changeSection(ctx, panel, 0, { gainDb }, 'move', false);
            frames.next();
            vi.advanceTimersByTime(100);
        }
        changeSection(ctx, panel, 0, {}, 'commit', false);
        return sent;
    };

    /** This window's model of the buffer, taking events as they arrive. */
    const receiver = () => {
        const { model } = boundTextModel(SOURCE);
        const binding = bindingOver({ [PATH]: model as never });
        binding.attachModel(PATH, model as never);
        setSessionEditorBinding(binding);
        const take = (event: SessionControlApplyEvent) =>
            applyRemoteCodePreview(event, null, CODE_STYLE);
        return { binding, model, take };
    };

    it('that ends where it began leaves no room', () => {
        const events = eventsOf([-10.5, 3]);
        expect(events.map((e) => 'live' in e && e.live === true)).toEqual([
            true,
            true,
            false,
        ]);
        const { model, take } = receiver();
        take(events[0]);
        expect(model.getValue()).toBe(SOURCE.replace('3 }', '-10.5 }'));
        const width = drawnWidth(model);
        take(events[1]);
        expect(model.getValue()).toBe(SOURCE);
        expect(drawnWidth(model)).toBe(width);
        take(events[2]);
        expect(roomsOf(model)).toEqual([]);
    });

    it('keeps its room on release until its commit arrives', () => {
        const [move, release] = eventsOf([-10.5]);
        const { model, take } = receiver();
        take(move);
        take(release);
        expect(model.getValue()).toBe(SOURCE.replace('3 }', '-10.5 }'));
        expect(roomsOf(model)).toHaveLength(1);
    });
});
