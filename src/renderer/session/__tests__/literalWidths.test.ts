import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import { realTextModel } from '../../app/__tests__/realTextModel';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { applyRemoteCodePreview } from '../../app/remoteControlPreview';
import { eqOn } from '../../eq/__tests__/eqHarness';
import { eqWriter } from '../../eq/eqCodeWriter';
import type { EqSectionChange } from '../../eq/eqPanelModel';
import { changeSection } from '../../eq/eqPanelOps';
import type { SessionControlApplyEvent } from '../../../shared/sessionTypes';
import { applySliderChange } from '../../app/sliderChange';
import {
    positionToVolts,
    sliderPositionCount,
} from '../../app/sliderPositions';
import { EditGesture } from '../../app/editGesture';
import { extractControls, isIncomplete } from '@shoreline/lang';
import { msSinceLiteralWrite } from '../literalWidths';
import { getSessionBridgeState, setSessionSnapshot } from '../sessionBridge';
import { setSessionEditorBinding } from '../sessionEditorBinding';
import type { YjsModelBinding } from '../yjsModelBinding';
import { panelPreviewOwner } from '../yjsPreviewRegions';
import { bindingOver, flushMicrotasks, inSession } from './bindingHarness';
import { boundTextModel } from './boundTextModel';
import { CODE_STYLE } from './peerApp';

/** Characters line 1 of `model` is drawn with. */
function drawnWidth(model: editor.ITextModel): number {
    const blanks = model
        .getLineDecorations(1)
        .map(({ options }) => options.after?.content.length ?? 0);
    return model.getLineLength(1) + blanks.reduce((a, b) => a + b, 0);
}

const widthsOf = (model: editor.ITextModel) =>
    model.getAllDecorations().filter(({ options }) => options.after);

/** The literals of `model` a width is held for, in their order. */
const heldIn = (model: editor.ITextModel) =>
    widthsOf(model).map(({ range }) => model.getValueInRange(range));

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
        expect(widthsOf(model)).toEqual([]);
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
        expect(widthsOf(model)).toEqual([]);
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
        ['d-1', "'c#-1'"],
        ['c10', "'a#-1'"],
        ['c11', "'a#10'"],
        ['c999999', "'a#999998'"],
    ])('holds the width of the longest name up to %s', (max, longest) => {
        expect(widthTo(max, "'d4'")).toBe(longest.length);
    });

    it.each([`c${'9'.repeat(25)}`, `c${'9'.repeat(400)}`])(
        'past counting holds the width of what is written',
        (max) => {
            expect(widthTo(max, "'d#4'")).toBe("'d#4'".length);
        },
    );
});

describe('the width another control holds', () => {
    const write = (gesture: EditGesture, text: string) =>
        gesture.writeLiterals([{ key: 'gain', text: () => text }], (source) => {
            const start = source.indexOf('5');
            return new Map([['gain', { end: start + 1, start }]]);
        });

    it('stays as wide as the widest value so far', () => {
        const { model } = boundTextModel('a.track({ gain: 5 })');
        const gesture = new EditGesture(model);
        // Through the value it began with, and back to it.
        const widths = ['4.973', '5', '-4', '5'].map((text) => {
            write(gesture, text);
            return drawnWidth(model);
        });
        expect(new Set(widths).size).toBe(1);
        gesture.end();
        expect(widthsOf(model)).toEqual([]);
    });

    it('is not held for code that is no literal', () => {
        const { model } = boundTextModel('a.track({ gain: 5 })');
        const version = model.getVersionId();
        const gesture = new EditGesture(model);
        gesture.write({ end: 1, start: 0, text: 'a.pan(1)' });
        expect(widthsOf(model)).toEqual([]);
        expect(msSinceLiteralWrite(model, version)).toBe(Infinity);
        gesture.end();
    });
});

describe('a width held in a session', () => {
    it.each([['this user'], ['a peer', 'mixer:a:gain']])(
        'stays while %s holds the starting value and others work elsewhere',
        async (_name, owner?: string) => {
            const { model, peerEdit, preview } = await inSession(
                'a.track({ gain: 5 })\nb: 1\nc',
            );
            preview('1', '7', 'slider:b');
            preview('5', '4.973', owner);
            const width = drawnWidth(model);
            preview('4.973', '5', owner);
            peerEdit((text) => text.insert(text.length, 'd'));
            expect(model.getValue()).toBe('a.track({ gain: 5 })\nb: 7\ncd');
            expect(drawnWidth(model)).toBe(width);
            preview('5', '4.9', owner);
            expect(drawnWidth(model)).toBe(width);
        },
    );

    it("goes when its panel's commit arrives, whatever else shows", async () => {
        const { model, peerEdit, preview } = await inSession(
            'a.eq({ gain: 3 })\nb.eq({ gain: 7 })',
        );
        preview('3', '-10.5', panelPreviewOwner('eq', 0));
        preview('-10.5', '4', panelPreviewOwner('eq', 0));
        preview('7', '-1.25', panelPreviewOwner('eq', 1));
        expect(widthsOf(model)).toHaveLength(2);
        peerEdit((text) => {
            text.delete(13, 1);
            text.insert(13, '4');
        });
        expect(model.getValue()).toBe(
            'a.eq({ gain: 4 })\nb.eq({ gain: -1.25 })',
        );
        expect(drawnWidth(model)).toBe(model.getLineLength(1));
        expect(heldIn(model)).toEqual(['-1.25']);
    });

    it('is its own beside one at the same column of another line', async () => {
        const { model, preview } = await inSession('a: 1\nb: 2');
        preview('1', '10', 'slider:a');
        preview('2', '-3.5', 'slider:b');
        expect(heldIn(model)).toEqual(['10', '-3.5']);
    });

    it.each<[string, (binding: YjsModelBinding) => void]>([
        ['its value is refused', (b) => b.resyncModel('main.sl')],
        ['its tab closes', (b) => b.syncOpenFiles(new Set())],
        [
            'the session starts again',
            (b) => {
                b.detachSession();
                b.attachSession();
            },
        ],
    ])('goes when %s', async (_name, end) => {
        const { binding, model, preview } = await inSession('a: 1');
        preview('1', '-1.5', 'slider:a');
        expect(heldIn(model)).toEqual(['-1.5']);
        end(binding);
        await flushMicrotasks();
        expect(widthsOf(model)).toEqual([]);
    });
});

describe("a peer's drag", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    const SOURCE = "$slider('x', 0.5, -2, 12)";
    const OWNER = 'slider:x';

    const setup = () => {
        const { binding, docText, id, model, type } = boundTextModel(SOURCE);
        const show = (was: string, text: string) => {
            const start = model.getValue().indexOf(was);
            binding.applyCodePreviewEdits(
                id,
                [{ end: start + was.length, start, text }],
                { owner: OWNER },
            );
        };
        return {
            /** This user's own gesture ends. */
            endOwn: () => binding.syncLocalPreviewToYjs(id),
            docText,
            model,
            release: () => {
                binding.settlePreview(id, OWNER);
                vi.runAllTimers();
            },
            show,
            type,
        };
    };

    it.each(['3', '0.5'])(
        'holds the code still until its lock is released at %s',
        (last) => {
            const { endOwn, model, release, show } = setup();
            show('0.5', '-1.234');
            const width = drawnWidth(model);
            show('-1.234', last);
            endOwn();
            expect(drawnWidth(model)).toBe(width);
            expect(widthsOf(model)).toHaveLength(1);
            release();
            expect(widthsOf(model)).toEqual([]);
            expect(model.getValue()).toBe(SOURCE);
        },
    );

    it('holds its width through what this user types before it', () => {
        const { docText, model, show, type } = setup();
        show('0.5', '-1.234');
        const width = drawnWidth(model);
        type(0, ' ');
        show('-1.234', '3');
        expect(drawnWidth(model)).toBe(width + 1);
        expect(heldIn(model)).toEqual(['3']);
        expect(docText()).toBe(` ${SOURCE}`);
    });

    it('counts as literal writes from the last text typed', () => {
        const { model, show, type } = setup();
        const start = model.getVersionId();
        expect(msSinceLiteralWrite(model, start)).toBe(Infinity);
        show('0.5', '3');
        vi.advanceTimersByTime(100);
        show('3', '4');
        vi.advanceTimersByTime(40);
        expect(msSinceLiteralWrite(model, start)).toBe(40);
        type(0, ' ');
        const typed = model.getVersionId();
        expect(msSinceLiteralWrite(model, typed)).toBe(Infinity);
        show('4', '5');
        expect(msSinceLiteralWrite(model, start)).toBe(Infinity);
        expect(msSinceLiteralWrite(model, typed)).toBe(0);
    });
});

describe('an EQ drag', () => {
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

    /** This window joins a session. The events its controls send. */
    const joinSession = () => {
        const sent: SessionControlApplyEvent[] = [];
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
        return sent;
    };

    /** Drags the section in this window's code. */
    const dragger = (path = PATH) => {
        const frames = stubFrames();
        const panelOn = eqOn(
            SOURCE,
            { sections: [{ freq: '1000hz', gain: 3 }] },
            `file://${path}.mts`,
        );
        const { binding, ctx, panel } = panelOn;
        setSessionEditorBinding(binding);
        return {
            ...panelOn,
            move: (change: EqSectionChange, ms = 100) => {
                changeSection(ctx, panel, 0, change, 'move', false);
                frames.next();
                vi.advanceTimersByTime(ms);
            },
            release: () => changeSection(ctx, panel, 0, {}, 'commit', false),
        };
    };

    /** The events a peer's drag through `changes`, one every `ms`, sends. */
    const eventsOf = (changes: readonly EqSectionChange[], ms?: number) => {
        const sent = joinSession();
        const { move, release } = dragger();
        changes.forEach((change) => move(change, ms));
        release();
        return sent;
    };

    /** Another peer's code, taking events as they arrive. */
    const receiver = () => {
        const { model } = realTextModel(SOURCE);
        const binding = bindingOver({ [PATH]: model });
        binding.attachModel(PATH, model);
        setSessionEditorBinding(binding);
        const take = (event: SessionControlApplyEvent) =>
            applyRemoteCodePreview(event, null, CODE_STYLE);
        return { model, take };
    };

    /** Moves of both numbers, and what the code then holds for them. */
    const MOVES: [EqSectionChange, string[]][] = [
        [{ freqHz: 12000, gainDb: -10.5 }, ["'12000hz'", '-10.5']],
        [{ freqHz: 90, gainDb: 1 }, ["'90hz'", '1']],
        [{ freqHz: 15000, gainDb: 0 }, ["'15000hz'", '0']],
    ];

    /** Checks `model` holds a width for each number through every move. */
    const expectBothHeld = (
        model: editor.ITextModel,
        make: (move: number) => void,
    ) => {
        const widths = MOVES.map(([, held], i) => {
            make(i);
            expect(heldIn(model)).toEqual(held);
            return drawnWidth(model);
        });
        expect(new Set(widths).size).toBe(1);
    };

    it('holds the width of each number it moves', () => {
        const { model, move, release } = dragger();
        expectBothHeld(model, (i) => move(MOVES[i][0]));
        release();
        expect(widthsOf(model)).toEqual([]);
    });

    it("holds the width of each number it moves in a peer's code", () => {
        const events = eventsOf(MOVES.map(([change]) => change));
        const { model, take } = receiver();
        expectBothHeld(model, (i) => take(events[i]));
    });

    it('that ends where it began leaves no gap', () => {
        const events = eventsOf([{ gainDb: -10.5 }, { gainDb: 3 }]);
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
        vi.runAllTimers();
        expect(widthsOf(model)).toEqual([]);
    });

    it('that ends where it began before saying so leaves no number behind', () => {
        const events = eventsOf([{ gainDb: -10.5 }, { gainDb: 3 }], 10);
        expect(events).toHaveLength(2);
        const { model, take } = receiver();
        events.forEach(take);
        expect(model.getValue()).toBe(SOURCE.replace('3 }', '-10.5 }'));
        vi.runAllTimers();
        expect(model.getValue()).toBe(SOURCE);
        expect(widthsOf(model)).toEqual([]);
    });

    it('holds its width on release until its commit arrives', () => {
        const [move, release] = eventsOf([{ gainDb: -10.5 }]);
        const { model, take } = receiver();
        take(move);
        take(release);
        expect(model.getValue()).toBe(SOURCE.replace('3 }', '-10.5 }'));
        expect(widthsOf(model)).toHaveLength(1);
    });

    it.each([{ panelIndex: 1 }, { panelKind: 'keyframes' }])(
        'outlasts the release of the panel at %o',
        (other) => {
            const [move, release] = eventsOf([{ gainDb: -10.5 }]);
            const { model, take } = receiver();
            take(move);
            take({ ...release, ...other } as SessionControlApplyEvent);
            vi.runAllTimers();
            expect(heldIn(model)).toEqual(['-10.5']);
        },
    );

    it.each([
        ['a shared file', PATH],
        ['a file of its own', '/elsewhere/song.sl'],
    ])('in %s lands what it shows when a run interrupts it', (_name, path) => {
        const sent = joinSession();
        const { ctx, docText, model, move, panel } = dragger(path);
        move({ gainDb: -10.532 });
        move({ gainDb: -10 });
        eqWriter.interrupt(ctx, panel);
        expect(docText()).toBe(SOURCE.replace('3 }', '-10 }'));
        expect(model.getValue()).toBe(docText());
        expect(widthsOf(model)).toEqual([]);
        // What the panel holds belongs to the patch the run replaces.
        expect(sent.every((e) => 'live' in e && e.live === true)).toBe(true);
    });

    it('leaves a number a peer drags too for its release when a run interrupts both', () => {
        const sent = joinSession();
        const { ctx, docText, move, panel, release } = dragger();
        move({ gainDb: -8 });
        move({ gainDb: -9 });
        // A peer makes the first of these moves too.
        applyRemoteCodePreview(sent[0], null, CODE_STYLE);
        eqWriter.interrupt(ctx, panel);
        expect(docText()).toBe(SOURCE);
        release();
        expect(docText()).toBe(SOURCE.replace('3 }', '-8 }'));
    });

    it('lands what it shows when a peer has moved the panel since', () => {
        joinSession();
        const { docText, model, move, panel, release } = dragger();
        move({ gainDb: -10.532 });
        move({ gainDb: -10 });
        // As the controller does with a peer's params.
        panel.pendingCode.clear();
        release();
        expect(docText()).toBe(SOURCE.replace('3 }', '-10 }'));
        expect(widthsOf(model)).toEqual([]);
    });
});
