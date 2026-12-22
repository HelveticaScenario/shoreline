import { describe, expect, it } from 'vitest';
import type { editor } from 'monaco-editor';
import '../../app/__tests__/realTextModel';
import { applySliderChange } from '../../app/sliderChange';
import {
    positionToVolts,
    sliderPositionCount,
} from '../../app/sliderPositions';
import { EditGesture } from '../../app/editGesture';
import { extractControls, isIncomplete } from '@shoreline/lang';
import { msSinceLiteralWrite } from '../literalRooms';
import { bindingOver } from './bindingHarness';
import { boundTextModel } from './boundTextModel';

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
