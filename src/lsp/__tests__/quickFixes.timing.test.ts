import { describe, expect, test } from 'vitest';
import { atCursor } from './cursorText';
import { open, quickFixes } from './quickFixHarness';
import { client, startClient } from './sharedClient';

/**
 * How much processor time half of the answers may take in this process. An
 * answer takes about 20 ms, and one above this shows long after a click.
 */
const ANSWER_MS = 300;

startClient();

describe('quick fixes arrive in time to show on a click', () => {
    const repeat = (count: number, text: (n: number) => string) =>
        Array.from({ length: count }, (_, n) => text(n)).join('');
    const item = (n: number) =>
        `  $saw('c${n % 6}', { shape: 1 }).lpf('${n + 1}00hz', 1),\n`;
    const voice = (n: number) =>
        `  const v${n} = $saw('c${n % 6}')\n    .lpf('${n + 1}00hz', 1)\n  v${n}.out()\n`;
    const link = (n: number) => `  .lpf('${n + 1}00hz', 1)\n`;

    test.each([
        [
            'short statements',
            `${repeat(60, (n) => `v${n}: $saw('c2')\n${link(n)}  .out()\n`)}a: $comp($pulse('2hz')|)\n`,
        ],
        [
            'a long list',
            `out: $mix([\n${repeat(125, item)}  $comp($pulse('2hz')|),\n${repeat(125, item)}]).out()\n`,
        ],
        [
            'a list on one line',
            `out: $mix([${repeat(40, item).replaceAll('\n', '')} $comp($pulse('2hz')|)])\n`,
        ],
        [
            'a long function',
            `function f() {\n${repeat(40, voice)}  $comp($pulse('2hz')|)\n${repeat(40, voice)}}\n`,
        ],
        [
            'a long chain',
            `out: $saw('c2')\n${repeat(20, link)}  .add($comp($pulse('2hz')|))\n${repeat(20, link)}`,
        ],
        [
            'a statement that is not finished',
            `${repeat(60, (n) => `v${n}: $saw('c2')\n${link(n)}`)}a: $comp($pulse('2hz'|)\n`,
        ],
    ])('in %s', async (_name, marked) => {
        const { position, text } = atCursor(marked);
        const uri = open(text);
        const range = { end: position, start: position };
        const times: number[] = [];
        for (let i = 0; i < 25; i++) {
            client.change(uri, `${text}const z = ${i}\n`, i + 2);
            const start = process.threadCpuUsage();
            const fixes = await quickFixes(uri, range, []);
            const { system, user } = process.threadCpuUsage(start);
            times.push((system + user) / 1000);
            expect(fixes.length).toBeGreaterThan(5);
        }
        // The first answers load the declarations and warm the code up.
        const late = times.slice(5).sort((a, b) => a - b);
        expect(late[10]).toBeLessThan(ANSWER_MS);
    });
});
