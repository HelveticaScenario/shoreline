import { expect, test, vi } from 'vitest';
import { buildPatchDocumentTree, parseShoreline } from '../index';

/** How many times `run` looks something up in a map or a set. */
function lookups(run: () => unknown): number {
    const spies = [
        vi.spyOn(Map.prototype, 'get'),
        vi.spyOn(Set.prototype, 'has'),
    ];
    try {
        run();
        return spies.reduce((sum, { mock }) => sum + mock.calls.length, 0);
    } finally {
        spies.forEach((spy) => spy.mockRestore());
    }
}

test.each([
    ['calls of one function', (i: number) => `console.log(${i})`],
    ['nested `var`s', (i: number) => `if (true) { var v${i} = ${i} }`],
])('the slots of many %s take work in step with their number', (_, line) => {
    const work = (length: number) => {
        const lines = Array.from({ length }, (_each, i) => line(i));
        const parsed = parseShoreline(lines.join('\n'), { cache: false });
        return lookups(() => buildPatchDocumentTree(parsed));
    };
    expect(work(800)).toBeLessThan(2.5 * work(400));
});
