import { expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { executePatchScript } from '../executor';
import { compiledPatch } from './runPatch';

test('a compiled patch runs without its text being parsed again', () => {
    const patch = compiledPatch(
        'const g = $cGroup("A")\nkick: $sine(f := $slider("f", 1, 0, 5, g)).scope()',
    );
    // Text of the same length and lines that no parser can read.
    const unreadable = patch.source.replace(/[^\n]/g, '(');
    const ran = executePatchScript(patch, schemas);
    const reran = executePatchScript({ ...patch, source: unreadable }, schemas);
    expect(reran.patch).toEqual(ran.patch);
    expect(reran.sliders).toEqual(ran.sliders);
});
