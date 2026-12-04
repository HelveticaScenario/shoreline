import { expect, test } from 'vitest';
import { openBridge } from './tscFixtures';

test('the compile time grows with the length of the patch, not its square', async () => {
    const { bridge } = openBridge();
    const patch = (tracks: number) =>
        Array.from(
            { length: tracks },
            (_, i) =>
                `const track${i} = __sl_track(${i}, 't${i}', {}, $saw());`,
        ).join('\n');
    const time = async (tracks: number) => {
        let best = Infinity;
        for (let i = 0; i < 3; i++) {
            const start = performance.now();
            await bridge.transpileModule(patch(tracks));
            best = Math.min(best, performance.now() - start);
        }
        return best;
    };
    await time(50);
    const short = await time(150);
    const long = await time(1500);
    // Ten times the patch: about 10 when linear, about 100 when quadratic.
    expect(long / short).toBeLessThan(40);
}, 30_000);
