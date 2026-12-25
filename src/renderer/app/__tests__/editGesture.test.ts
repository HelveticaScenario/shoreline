import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { editor } from 'monaco-editor';

import { Selection } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/core/selection';
import type { TextModel } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/model/textModel';
import { format, realTextModel, settle } from './realTextModel';
import { rangeOfSpan } from '../../components/monaco/positions';
import { EditGesture, gestureOn } from '../editGesture';

const SOURCE = '$a(1);\n$b(2);\n';

/** Where `text` stands in `source`. */
const spanOf = (source: string, text: string) => {
    const start = source.indexOf(text);
    return { end: start + text.length, start };
};

/** Finds the digits inside `$a(...)` as literal `a`, counting its calls. */
function locator() {
    const locate = vi.fn((source: string) => {
        const match = /\$a\((\d+)\)/.exec(source);
        const start = match ? match.index + 3 : 0;
        return new Map(
            match ? [['a', { end: start + match[1].length, start }]] : [],
        );
    });
    const set = (gesture: EditGesture, value: number) =>
        gesture.writeLiterals([{ key: 'a', text: () => `${value}` }], locate);
    return { locate, set };
}

/** Formatting that puts a space before every `.b`. */
function spaceBeforeB(model: editor.ITextModel) {
    const at = model.getValue().indexOf('.b');
    const range = rangeOfSpan(model, { end: at, start: at });
    return Promise.resolve([{ range, text: ' ' }]);
}

beforeEach(() => {
    vi.useRealTimers();
});

describe('literals', () => {
    test('are found once and replaced from then on', () => {
        const { model, text, undo } = realTextModel(SOURCE);
        const { locate, set } = locator();
        const gesture = new EditGesture(model);
        set(gesture, 5);
        set(gesture, 60);
        set(gesture, 7);
        gesture.end();
        expect(text()).toBe('$a(7);\n$b(2);\n');
        expect(locate).toHaveBeenCalledTimes(1);
        undo();
        expect(text()).toBe(SOURCE);
        expect(format).not.toHaveBeenCalled();
    });

    test('follow edits made around them', () => {
        const { model, text, type } = realTextModel(SOURCE);
        const { locate, set } = locator();
        const gesture = new EditGesture(model);
        set(gesture, 5);
        type(0, '// a comment\n');
        set(gesture, 6);
        expect(text()).toBe('// a comment\n$a(6);\n$b(2);\n');
        expect(locate).toHaveBeenCalledTimes(1);
    });

    test('are found again once something else has changed them', () => {
        const { model, text, type, undo } = realTextModel(SOURCE);
        const { locate, set } = locator();
        const gesture = new EditGesture(model);
        set(gesture, 5);
        type(text().indexOf('5') + 1, '0');
        set(gesture, 6);
        expect(text()).toBe('$a(6);\n$b(2);\n');
        undo();
        undo();
        undo();
        expect(text()).toBe(SOURCE);
        set(gesture, 7);
        expect(text()).toBe('$a(7);\n$b(2);\n');
        expect(locate).toHaveBeenCalledTimes(3);
    });

    test.each([
        ['are inserted at every step', true, ['6', '8']],
        ['are dropped once they cannot be inserted', false, ['6']],
    ])('that are not found %s', (_name, inserts, expected) => {
        const { model, text } = realTextModel(SOURCE);
        const { locate } = locator();
        const gesture = new EditGesture(model);
        const inserted: string[] = [];
        const write = (a: string, b: string) =>
            gesture.writeLiterals(
                [
                    { key: 'b', text: () => b },
                    { key: 'a', text: () => a },
                ],
                locate,
                (w) => {
                    inserted.push(w.text());
                    return inserts;
                },
            );
        write('5', '6');
        expect(text()).toBe('$a(5);\n$b(2);\n');
        write('7', '8');
        expect(text()).toBe('$a(7);\n$b(2);\n');
        expect(inserted).toEqual(expected);
        expect(locate).toHaveBeenCalledTimes(inserts ? 2 : 1);
    });

    test('are written together, as one change', () => {
        const { model, text } = realTextModel(SOURCE);
        const gesture = new EditGesture(model);
        const onChange = vi.fn();
        model.onDidChangeContent(onChange);
        const locate = (source: string) =>
            new Map([
                ['b', spanOf(source, '2')],
                ['a', spanOf(source, '1')],
            ]);
        const write = (a: string, b: string) =>
            gesture.writeLiterals(
                [
                    { key: 'b', text: () => b },
                    { key: 'a', text: () => a },
                ],
                locate,
            );
        write('100', '200');
        write('3', '4');
        expect(text()).toBe('$a(3);\n$b(4);\n');
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    test('already holding the value are not rewritten', () => {
        const { model } = realTextModel(SOURCE);
        const before = model.getVersionId();
        locator().set(new EditGesture(model), 1);
        expect(model.getVersionId()).toBe(before);
    });

    test('keep the character they open with', () => {
        const { model, text } = realTextModel('$a("c4")');
        new EditGesture(model).writeLiterals(
            [{ key: 'a', text: (opening) => `${opening}d4${opening}` }],
            (source) => new Map([['a', spanOf(source, '"c4"')]]),
        );
        expect(text()).toBe('$a("d4")');
    });
});

describe('undo', () => {
    test('a gesture is apart from the typing before and after it', () => {
        const { model, redo, text, type, undo } = realTextModel(SOURCE);
        const { set } = locator();
        type(SOURCE.length, '// x');
        const gesture = new EditGesture(model);
        set(gesture, 5);
        set(gesture, 6);
        gesture.end();
        type(0, '/');
        type(0, '/');
        undo();
        expect(text()).toBe('$a(6);\n$b(2);\n// x');
        undo();
        expect(text()).toBe('$a(1);\n$b(2);\n// x');
        redo();
        expect(text()).toBe('$a(6);\n$b(2);\n// x');
        undo();
        undo();
        expect(text()).toBe(SOURCE);
    });

    test('text typed during a gesture is a step of its own', () => {
        const { model, text, type, undo } = realTextModel(SOURCE);
        const { set } = locator();
        const gesture = new EditGesture(model);
        set(gesture, 5);
        type(0, '/');
        set(gesture, 6);
        set(gesture, 7);
        undo();
        expect(text()).toBe('/$a(5);\n$b(2);\n');
        undo();
        expect(text()).toBe('$a(5);\n$b(2);\n');
    });

    test('a gesture that never ended leaves its step closed', () => {
        const { model, text, type, undo } = realTextModel(SOURCE);
        locator().set(new EditGesture(model), 5);
        type(0, '/');
        undo();
        expect(text()).toBe('$a(5);\n$b(2);\n');
    });

    test('a gesture that changes nothing adds no step', () => {
        const { model, text, type, undo } = realTextModel(SOURCE);
        type(0, '/');
        const gesture = new EditGesture(model);
        locator().set(gesture, 1);
        gesture.end();
        undo();
        expect(text()).toBe(SOURCE);
    });
});

/** Adds `.b()` after `$a(1)`. */
const reshape = (gesture: EditGesture) =>
    gesture.write({ end: 5, start: 5, text: '.b()' });

describe('reshaping edits', () => {
    test('are formatted inside their undo step', async () => {
        const { model, text, undo } = realTextModel(SOURCE);
        format.mockImplementation(spaceBeforeB);
        const gesture = new EditGesture(model);
        reshape(gesture);
        gesture.end();
        expect(format).toHaveBeenCalledExactlyOnceWith(model, 5);
        await settle();
        expect(text()).toBe('$a(1) .b();\n$b(2);\n');
        undo();
        expect(text()).toBe(SOURCE);
    });

    test('are formatted once, at the end of a drag that goes on', async () => {
        const { model, text, undo } = realTextModel(SOURCE);
        const { set } = locator();
        format.mockImplementation(spaceBeforeB);
        const gesture = new EditGesture(model);
        reshape(gesture);
        for (let value = 2; value < 62; value++) {
            set(gesture, value);
        }
        expect(format).not.toHaveBeenCalled();
        gesture.end();
        await settle();
        expect(text()).toBe('$a(61) .b();\n$b(2);\n');
        undo();
        expect(text()).toBe(SOURCE);
    });

    test('that take text out ask about the statement it was in', () => {
        const { model } = realTextModel('a: $x().track();\nb: $y();\n');
        const gesture = new EditGesture(model);
        gesture.write({ end: 15, start: 7, text: '' });
        gesture.end();
        expect(format).toHaveBeenCalledWith(model, 6);
    });

    test('that start on a new line ask about what they add', () => {
        const { model } = realTextModel('a: $x()');
        const gesture = new EditGesture(model);
        gesture.write({ end: 7, start: 7, text: '\n$setMainGain(2)\n' });
        gesture.end();
        expect(format).toHaveBeenCalledWith(model, 8);
    });

    test.each([
        ['1', '2.5'],
        ['-3', '4'],
        ['1e-3', '4'],
        ['-2.5E+10', '4'],
        ['1_000.5', '4'],
        ['.5', '0x1F'],
        ['true', 'false'],
    ])('do not include %s becoming %s', (from, to) => {
        const { model, text } = realTextModel(`$a(${from})`);
        const gesture = new EditGesture(model);
        gesture.write({ end: 3 + from.length, start: 3, text: to }, 'a');
        const locate = vi.fn();
        gesture.writeLiterals([{ key: 'a', text: () => '9' }], locate);
        gesture.end();
        expect(text()).toBe('$a(9)');
        expect(locate).not.toHaveBeenCalled();
        expect(format).not.toHaveBeenCalled();
    });

    test.each(['1-3', '0xe-3', '1e-x', '1.toFixed', 'e-3', '1e'])(
        'include %s becoming a number',
        (from) => {
            const { model } = realTextModel(`$a(${from})`);
            const gesture = new EditGesture(model);
            gesture.write({ end: 3 + from.length, start: 3, text: '4' }, 'a');
            gesture.end();
            expect(format).toHaveBeenCalledTimes(1);
        },
    );

    test('do not include a value written as it stands', () => {
        const { model } = realTextModel('$a(1)');
        const gesture = new EditGesture(model);
        gesture.write({ end: 4, start: 3, text: '1' }, 'a');
        const locate = vi.fn();
        gesture.writeLiterals([{ key: 'a', text: () => '9' }], locate);
        gesture.write({ end: 2, start: 0, text: '$a' });
        gesture.end();
        expect(locate).not.toHaveBeenCalled();
        expect(format).not.toHaveBeenCalled();
    });

    test('stay as written when text is typed during the wait', async () => {
        const { model, text, type, undo } = realTextModel(SOURCE);
        let answer: (edits: Awaited<ReturnType<typeof format>>) => void;
        format.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        const gesture = new EditGesture(model);
        reshape(gesture);
        const edits = await spaceBeforeB(model);
        gesture.end();
        type(model.getValueLength(), '//');
        answer!(edits);
        await settle();
        expect(text()).toBe('$a(1).b();\n$b(2);\n//');
        undo();
        expect(text()).toBe('$a(1).b();\n$b(2);\n');
        undo();
        expect(text()).toBe(SOURCE);
    });

    test.each([
        [301, '$a(1).b();\n$b(2);\n'],
        [299, '$a(1) .b();\n$b(2);\n'],
    ])('answered after %i ms leave the text as %j', async (ms, after) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
        const { model, text } = realTextModel(SOURCE);
        format.mockImplementation(async () => {
            const edits = await spaceBeforeB(model);
            await new Promise((resolve) => setTimeout(resolve, ms));
            return edits;
        });
        const gesture = new EditGesture(model);
        reshape(gesture);
        gesture.end();
        await vi.advanceTimersByTimeAsync(ms);
        expect(text()).toBe(after);
    });

    test.each([null, []])(
        'stay as written when the answer is %j',
        async (a) => {
            format.mockResolvedValue(a);
            const { model, text, type, undo } = realTextModel(SOURCE);
            const gesture = new EditGesture(model);
            reshape(gesture);
            gesture.end();
            await settle();
            expect(text()).toBe('$a(1).b();\n$b(2);\n');
            type(0, '/');
            undo();
            expect(text()).toBe('$a(1).b();\n$b(2);\n');
        },
    );

    test('in a closed document are left', async () => {
        format.mockImplementation(spaceBeforeB);
        const { model } = realTextModel(SOURCE);
        const gesture = new EditGesture(model);
        reshape(gesture);
        gesture.end();
        model.dispose();
        await settle();
        const { locate, set } = locator();
        set(gesture, 3);
        expect(locate).not.toHaveBeenCalled();
        gesture.end();
    });

    test('followed by typing are not formatted', () => {
        const { model, type } = realTextModel(SOURCE);
        const gesture = new EditGesture(model);
        reshape(gesture);
        type(0, '/');
        gesture.end();
        expect(format).not.toHaveBeenCalled();
    });

    test('are formatted when a gesture on another model takes over', () => {
        const { model } = realTextModel(SOURCE);
        const gesture = gestureOn(null, model);
        reshape(gesture);
        gestureOn(gesture, realTextModel(SOURCE).model);
        expect(format).toHaveBeenCalledExactlyOnceWith(model, 5);
    });
});

test('an ended gesture leaves nothing tracked in the model', () => {
    const { model } = realTextModel(SOURCE);
    const gesture = new EditGesture(model);
    locator().set(gesture, 5);
    reshape(gesture);
    gesture.end();
    expect(model.getAllDecorations()).toEqual([]);
});

describe('the caret', () => {
    /** An editor showing `shown`, whose caret undo and redo move, as the
     *  editor's own cursor does. */
    const editorOf = (shown: editor.ITextModel, caret: Selection) => {
        const view = {
            caret: [caret],
            emitContentChangeEvent() {},
            onDidChangeContentOrInjectedText(e: {
                rawContentChangedEvent?: { resultingSelection?: Selection[] };
            }) {
                const moved = e.rawContentChangedEvent?.resultingSelection;
                if (moved && moved.length > 0) {
                    view.caret = moved;
                }
            },
        };
        (shown as unknown as TextModel).registerViewModel(view as never);
        return {
            getModel: () => shown,
            getSelections: () => view.caret,
            view,
        };
    };
    /** After the `1` of `$a(1)`. */
    const AFTER_LITERAL = new Selection(1, 5, 1, 5);
    const ELSEWHERE = new Selection(2, 1, 2, 1);

    test('stays where the user put it when a panel edit is undone and redone', () => {
        const { model, redo, undo } = realTextModel(SOURCE);
        const shown = editorOf(model, AFTER_LITERAL);
        const gesture = new EditGesture(model, shown);
        locator().set(gesture, 500);
        gesture.end();
        shown.view.caret = [ELSEWHERE];
        undo();
        expect(shown.view.caret).toEqual([AFTER_LITERAL]);
        shown.view.caret = [ELSEWHERE];
        redo();
        expect(shown.view.caret).toEqual([AFTER_LITERAL]);
    });

    test('of an editor showing another model is left alone', () => {
        const { model, undo } = realTextModel(SOURCE);
        const other = editorOf(realTextModel(SOURCE).model, AFTER_LITERAL);
        const gesture = new EditGesture(model, other);
        locator().set(gesture, 500);
        gesture.end();
        const watching = editorOf(model, ELSEWHERE);
        undo();
        expect(watching.view.caret).toEqual([ELSEWHERE]);
    });
});
