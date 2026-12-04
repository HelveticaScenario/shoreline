import { expect, test } from 'vitest';
import { lowerShoreline, parseShoreline } from '@shoreline/lang';
import { cpuTimeOf } from './cpuTime';

const TRACKS = Array.from({ length: 200 }, (_, i) => i);

test.each([
    [
        'a ring of 200 tracks',
        TRACKS.map(
            (i) =>
                `const x${i} = t${(i + 1) % 200}.amp(1)\nconst y${i} = x${i}.amp(1)\nt${i}: $saw(1).amp(y${i})`,
        ),
    ],
    [
        '200 tracks that all read each other',
        TRACKS.map(
            (i) => `t${i}: $mix(${TRACKS.map((j) => `t${j}`).join(', ')})`,
        ),
    ],
])('the cycles of %s are found in time', (_, statements) => {
    const parsed = parseShoreline(statements.join('\n'), { cache: false });
    let code = '';
    const ms = cpuTimeOf(() => {
        ({ code } = lowerShoreline(parsed, 'check'));
    });
    expect(code.match(/__SlTap<__SlTrack>;/g)).toHaveLength(200);
    expect(ms).toBeLessThan(2000);
});
