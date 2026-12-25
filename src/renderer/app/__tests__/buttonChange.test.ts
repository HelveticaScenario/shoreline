import { describe, expect, test, vi } from 'vitest';

import { format, realTextModel } from './realTextModel';
import { applyButtonChange, applyGroupCollapse } from '../buttonChange';
import { EditGesture } from '../editGesture';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';

const TOGGLE = {
    callStart: 0,
    group: [],
    label: 'drone',
    mode: 'toggle' as const,
};
const GATE = { callStart: 0, group: [], label: 'hit', mode: 'gate' as const };

describe('applyButtonChange', () => {
    test('a live toggle drives the gate voltage and rewrites its state literal', () => {
        const { model, text } = realTextModel(
            "$toggleBtn('drone', false).track();",
        );
        const setModuleParam = vi.fn();

        applyButtonChange(
            TOGGLE,
            [TOGGLE],
            true,
            '__button_drone',
            new EditGesture(model),
            setModuleParam,
        );

        expect(setModuleParam).toHaveBeenCalledWith(
            '__button_drone',
            '$signal',
            [{ op: 'set', path: ['value'], value: 5 }],
        );
        expect(text()).toBe("$toggleBtn('drone', true).track();");
    });

    test('a toggle not in the running patch rewrites the code but leaves the engine alone', () => {
        const { model, text } = realTextModel(
            "$toggleBtn('drone', false).track();",
        );
        const setModuleParam = vi.fn();

        applyButtonChange(
            TOGGLE,
            [TOGGLE],
            true,
            null,
            new EditGesture(model),
            setModuleParam,
        );

        expect(setModuleParam).not.toHaveBeenCalled();
        expect(text()).toBe("$toggleBtn('drone', true).track();");
    });

    test('leaves alone another shown toggle that has its place', () => {
        const source = "$toggleBtn('pad', false);";
        const { model, text } = realTextModel(source);
        applyButtonChange(
            TOGGLE,
            [TOGGLE, { ...TOGGLE, callStart: 28, label: 'pad' }],
            true,
            null,
            new EditGesture(model),
            vi.fn(),
        );
        expect(text()).toBe(source);
    });

    test('a gate drives the engine but never touches the source', () => {
        const { model, text } = realTextModel("$btn('hit').track();");
        const setModuleParam = vi.fn();

        for (const pressed of [true, false]) {
            applyButtonChange(
                GATE,
                [GATE],
                pressed,
                '__button_hit',
                new EditGesture(model),
                setModuleParam,
            );
        }

        expect(setModuleParam.mock.calls.map((c) => c[2])).toEqual([
            [{ op: 'set', path: ['value'], value: 5 }],
            [{ op: 'set', path: ['value'], value: 0 }],
        ]);
        expect(text()).toBe("$btn('hit').track();");
    });
});

const LAYOUT = { ...CODE_STYLE, tabWidth: 2 };

/** Collapses the `$cGroup` call at the start of `source`, as one gesture. */
function collapseFirst(source: string) {
    const document = realTextModel(source);
    const gesture = new EditGesture(document.model);
    applyGroupCollapse(
        { callStart: 0, group: [], label: 'not its label' },
        [],
        true,
        gesture,
        LAYOUT,
    );
    gesture.end();
    return document;
}

describe('applyGroupCollapse', () => {
    test('formats a call it adds params to', () => {
        collapseFirst("$cGroup('Filter');");
        expect(format).toHaveBeenCalledTimes(1);
    });

    test('formats nothing when it swaps a literal', () => {
        collapseFirst("$cGroup('Filter', { collapsed: false });");
        expect(format).not.toHaveBeenCalled();
    });

    test('is one undo step', () => {
        const source = "$cGroup('Filter');";
        const { text, undo } = collapseFirst(source);
        expect(text()).toBe("$cGroup('Filter', { collapsed: true });");
        undo();
        expect(text()).toBe(source);
    });

    test('finds a group that code typed above it has just moved', () => {
        const { model, text } = realTextModel("// a\n$cGroup('Filter');");
        applyGroupCollapse(
            { callStart: 0, group: [], label: 'Filter' },
            [],
            true,
            new EditGesture(model),
            LAYOUT,
        );
        expect(text()).toBe("// a\n$cGroup('Filter', { collapsed: true });");
    });

    test('leaves alone another shown group that has its place', () => {
        const source = "$cGroup('Filter');";
        const { model, text } = realTextModel(source);
        const at = (label: string) => ({ callStart: 0, group: [], label });
        applyGroupCollapse(
            at('Amp'),
            [at('Amp'), at('Filter')],
            true,
            new EditGesture(model),
            LAYOUT,
        );
        expect(text()).toBe(source);
    });
});
