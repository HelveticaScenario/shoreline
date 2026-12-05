import { describe, expect, test } from 'vitest';

import type { editor } from 'monaco-editor';
import { createControlAnchors } from '../controlAnchors';
import { realTextModel } from './realTextModel';

const SOURCE = "$slider('vol', 1, 0, 2);\nconst t = $toggleBtn('t', true);";

function anchorsFor(model: editor.ITextModel) {
    return createControlAnchors(model, [
        {
            fnName: '$slider',
            moduleId: 'S',
            sourceLocation: { column: 1, line: 1 },
        },
        {
            fnName: '$toggleBtn',
            moduleId: 'T',
            sourceLocation: { column: 11, line: 2 },
        },
    ]);
}

describe('ControlAnchors', () => {
    test('anchors each call at its callee name', () => {
        const { model } = realTextModel(SOURCE);
        const anchors = anchorsFor(model);
        expect(anchors.offsetOf('S')).toBe(0);
        expect(anchors.offsetOf('T')).toBe(SOURCE.indexOf('$toggleBtn'));
        expect(anchors.offsetOf('missing')).toBeNull();
    });

    test('follows the call as the code before it is edited', () => {
        const { model, text, type } = realTextModel(SOURCE);
        const anchors = anchorsFor(model);
        type(0, '// intro\n');
        expect(anchors.offsetOf('S')).toBe('// intro\n'.length);
        expect(anchors.offsetOf('T')).toBe(text().indexOf('$toggleBtn'));
    });

    test('renaming the label keeps the anchor', () => {
        const { model, text, type } = realTextModel(SOURCE);
        const anchors = anchorsFor(model);
        const label = text().indexOf("'vol'");
        type(label, "'volume'", label + 5);
        expect(anchors.offsetOf('S')).toBe(0);
    });

    test('renaming its group keeps a grouped control anchored', () => {
        const { model, text, type } = realTextModel(
            "const g = $cGroup('G');\n$slider('x', 1, 0, 2, g);",
        );
        const anchors = createControlAnchors(model, [
            {
                fnName: '$slider',
                moduleId: 'S',
                sourceLocation: { column: 1, line: 2 },
            },
        ]);
        expect(anchors.offsetOf('S')).toBe(text().indexOf('$slider('));
        const label = text().indexOf("'G'");
        type(label, "'Group'", label + 3);
        expect(anchors.offsetOf('S')).toBe(text().indexOf('$slider('));
    });

    test('editing the callee name drops the anchor', () => {
        const { model, type } = realTextModel(SOURCE);
        const anchors = anchorsFor(model);
        type(2, '', 4);
        expect(anchors.offsetOf('S')).toBeNull();
    });

    test('a call site the document no longer has gets no anchor', () => {
        const { model } = realTextModel("$btn('x');");
        const anchors = createControlAnchors(model, [
            {
                fnName: '$slider',
                moduleId: 'S',
                sourceLocation: { column: 5, line: 1 },
            },
            {
                fnName: '$btn',
                moduleId: 'B',
                sourceLocation: { column: 1, line: 9 },
            },
            { fnName: '$btn', moduleId: 'C' },
        ]);
        expect(anchors.offsetOf('S')).toBeNull();
        expect(anchors.offsetOf('B')).toBeNull();
        expect(anchors.offsetOf('C')).toBeNull();
        expect(model.getAllDecorations()).toEqual([]);
    });

    test('clear removes the decorations; a disposed model resolves nothing', () => {
        const { model } = realTextModel(SOURCE);
        const anchors = anchorsFor(model);
        anchors.clear();
        expect(model.getAllDecorations()).toEqual([]);

        const { model: other } = realTextModel(SOURCE);
        const otherAnchors = anchorsFor(other);
        other.dispose();
        expect(otherAnchors.offsetOf('S')).toBeNull();
        otherAnchors.clear();
    });
});
