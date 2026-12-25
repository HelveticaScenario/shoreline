/** Controls given a $cGroup carry its path, and the panel can place each one. */

import { describe, expect, test } from 'vitest';
import { assertControlsPlaced } from '../controlPlacement';
import { compiledPatch, runPatch } from './runPatch';
import { execPatch } from './patchQueries';

describe('control groups', () => {
    test('controls given a group carry its path', () => {
        const result = runPatch(`
            const synth = $cGroup("Synth")
            const amp = $cGroup("Amp", { collapsed: true, group: synth })
            out: $saw($slider("Root", "c3", "c2", "c5", synth))
                .amp($slider("Level", 0.5, 0, 1, amp))
            out2: $btn("Kick", $cGroup("Fx"))
            out3: $toggleBtn("Hold", false, amp)
        `);
        expect(result.sliders.map((s) => [s.group, s.label])).toEqual([
            [['Synth'], 'Root'],
            [['Synth', 'Amp'], 'Level'],
        ]);
        expect(result.buttons.map((b) => [b.group, b.label])).toEqual([
            [['Fx'], 'Kick'],
            [['Synth', 'Amp'], 'Hold'],
        ]);
    });

    test('a group in a class static block holds its own controls', () => {
        const { sliders } = runPatch(`
            const g = $cGroup("A")
            const _ = (() => {
                class Voice {
                    static {
                        const g = $cGroup("B")
                        $slider("s", 1, 0, 5, g)
                    }
                }
            })()
        `);
        expect(sliders.map(({ group, label }) => [label, group])).toEqual([
            ['s', ['B']],
        ]);
    });

    test('$cGroup returns an opaque reference, not a factory object', () => {
        expect(() =>
            execPatch(
                'const g = $cGroup("G")\nconst _ = g.slider("x", 1, 0, 2)',
            ),
        ).toThrow();
        expect(() =>
            execPatch(
                'const g = $cGroup("G")\nconst _ = (() => { if (g.label !== "G" || Object.isFrozen(g) !== true) throw new Error("bad ref") })()',
            ),
        ).not.toThrow();
    });

    test('a group argument must come from $cGroup', () => {
        expect(() => execPatch('$btn("b", { label: "G" })')).toThrow(
            'group must be the result of a $cGroup() call',
        );
        expect(() => execPatch('$slider("s", 1, 0, 2, 3)')).toThrow(
            'group must be the result of a $cGroup() call',
        );
        expect(() => execPatch('$cGroup("A", { group: "G" })')).toThrow(
            'group must be the result of a $cGroup() call',
        );
    });

    test('labels are unique within a group, not across groups', () => {
        const result = runPatch(`
            out: $slider("cut", 1, 0, 2)
            out2: $slider("cut", 1, 0, 2, $cGroup("A"))
            out3: $slider("cut", 1, 0, 2, $cGroup("B"))
        `);
        expect(new Set(result.sliders.map((s) => s.moduleId)).size).toBe(3);
        expect(() =>
            execPatch(`
                const a = $cGroup("A")
                const s = $slider("cut", 1, 0, 2, a)
                const b = $btn("cut", a)
            `),
        ).toThrow('label "cut" is already used by a $slider() in group "A"');
    });

    test('group labels are unique among siblings', () => {
        expect(() =>
            execPatch('const a = $cGroup("A")\nconst b = $cGroup("A")'),
        ).toThrow('$cGroup() label "A" must be unique');
        expect(() =>
            execPatch(
                'const x1 = $cGroup("X", { group: $cGroup("A") })\nconst x2 = $cGroup("X", { group: $cGroup("B") })',
            ),
        ).not.toThrow();
    });

    test('params must be an object literal with a boolean collapsed', () => {
        expect(() => execPatch('const g = $cGroup("A", true)')).toThrow(
            'second argument must be a { collapsed, group } object',
        );
        // A params object the panel cannot read in place.
        expect(() =>
            execPatch(
                'const opts = { collapsed: true }\nconst g = $cGroup("A", opts)',
            ),
        ).toThrow('$cGroup params written as an object literal');
        expect(() =>
            execPatch('const g = $cGroup("A", { collapsed: 1 })'),
        ).toThrow('collapsed must be a true or false literal');
        expect(() =>
            execPatch('const g = $cGroup("A", { colapsed: true })'),
        ).toThrow('accept only collapsed and group, not colapsed');
        expect(() => execPatch('const g = $cGroup("A", {}, 2)')).toThrow(
            'takes a label and an optional { collapsed, group } object',
        );
    });

    test('a control or group the Control panel cannot place is rejected', () => {
        // A group passed as a parameter, and an aliased factory.
        expect(() =>
            execPatch(`
                const voice = (g: any) => $btn("b", g)
                out: voice($cGroup("A"))
            `),
        ).toThrow('Control "b" at line 2 must be created by');
        expect(() =>
            execPatch('const s = $slider\nout: s("x", 1, 0, 2)'),
        ).toThrow('Control "x" at line 2 must be created by');
        expect(() =>
            execPatch(`const _ = (() => {
                let parent = $cGroup("P")
                return $cGroup("C", { group: parent })
            })()`),
        ).toThrow('Control "C" at line 3 must be created by');
    });

    test('a control the panel would place in a different group is rejected', () => {
        // The scan cannot see a computed key, so the panel shows B at the
        // root while evaluation nests it under A.
        expect(() =>
            execPatch(
                'const a = $cGroup("A")\nconst b = $cGroup("B", { ["group"]: a })',
            ),
        ).toThrow('Control "B" at line 2 must be created by');
        // A quoted key is read the same way by both.
        const result = runPatch(
            'const a = $cGroup("A")\nout: $btn("x", $cGroup("B", { "group": a }))',
        );
        expect(result.buttons[0].group).toEqual(['A', 'B']);
    });

    test('a scanned group path that differs from evaluation is rejected', () => {
        const source = 'const a = $cGroup("A")\n$btn("x", a)';
        const { controls } = compiledPatch(source).runTable;
        const sourceLocation = {
            column: 1,
            line: 2,
            offset: source.indexOf('$btn'),
        };
        const place = (group: string[]) =>
            assertControlsPlaced(controls, [
                { group, label: 'x', sourceLocation },
            ]);
        expect(() => place(['A'])).not.toThrow();
        expect(() => place(['Z'])).toThrow(
            'Control "x" at line 2 is in group "Z" when evaluated, but the Control panel would place it in "A"',
        );
    });

    test('a quoted collapsed key must still be a boolean literal', () => {
        expect(() => execPatch('$cGroup("A", { "collapsed": 1 })')).toThrow(
            'collapsed must be a true or false literal',
        );
    });

    test('an unrelated .slider() method is not treated as a control', () => {
        expect(() =>
            execPatch(
                'const ui = { slider: (x) => x }\nout: $sine(ui.slider(440))',
            ),
        ).not.toThrow();
    });
});
