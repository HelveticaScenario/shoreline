import schemas from '@modular/core/schemas.json';
import { describe, expect, test } from 'vitest';
import { buildLibSource } from '../../dsl/typescriptLibGen';
import { PatchRefactors } from '../patchRefactors';

const STYLE = {
    convertTabsToSpaces: true,
    eol: '\n',
    semi: false,
    singleQuote: true,
    tabSize: 2,
};

const refactors = new PatchRefactors(buildLibSource(schemas));

function apply(
    source: string,
    edits: { start: number; end: number; newText: string }[],
): string {
    return [...edits]
        .sort((a, b) => b.start - a.start)
        .reduce(
            (text, e) => text.slice(0, e.start) + e.newText + text.slice(e.end),
            source,
        );
}

describe('refactors on a lowered patch', () => {
    test('an extract past a binding and a label edits the patch', () => {
        const source = "$sine(a := 1)\nbass: $saw('c2').lpf(800)";
        const start = source.indexOf('800');
        const end = start + 3;
        const offered = refactors.refactors(source, start, end, true);
        const constant = offered.find(
            (r) => r.kind === 'refactor.extract.constant',
        );
        expect(constant).toBeDefined();
        const result = refactors.edits(
            source,
            start,
            end,
            constant!.refactor,
            constant!.action,
            STYLE,
        );
        expect(result).not.toBeNull();
        const edited = apply(source, result!.edits);
        expect(edited).toContain('$sine(a := 1)');
        expect(edited).toMatch(/bass: \$saw\('c2'\)\.lpf\(\w+\)/);
        expect(edited).not.toContain('__track');
        const named = /const (\w+) = 800/.exec(edited)![1];
        expect(
            edited.slice(
                result!.renameOffset,
                result!.renameOffset! + named.length,
            ),
        ).toBe(named);
    });
});
