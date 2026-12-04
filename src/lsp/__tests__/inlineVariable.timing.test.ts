import { expect, test } from 'vitest';
import { applyCodeAction } from './lspTestHarness';
import { inlineActions } from './inlineHarness';
import { client, startClient } from './sharedClient';

startClient();

test('a variable with 600 uses is inlined in a moment', async () => {
    const tracks = (value: string, factor: string) =>
        Array.from(
            { length: 300 },
            (_, i) => `t${i}: $saw(${factor} * 2).amp(${value})\n`,
        ).join('');
    const start = process.threadCpuUsage();
    const { actions, uri } = await inlineActions(
        `const |freq = 1 + 2\n${tracks('freq', 'freq')}`,
    );
    const { system, user } = process.threadCpuUsage(start);
    const { text } = await applyCodeAction(client, uri, actions[0]);
    expect(text).toBe(tracks('1 + 2', '(1 + 2)'));
    expect((system + user) / 1000).toBeLessThan(3000);
});
