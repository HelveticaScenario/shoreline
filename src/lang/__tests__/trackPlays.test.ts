import { expect, test } from 'vitest';
import {
    buildScopes,
    isPlayedMono,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import { strictParse } from './strictParse';

/** Whether a mono track plays the call of `voice` in `source`. */
function playsVoiceMono(source: string): boolean {
    const program = strictParse(source);
    const calls: ShorelineNode[] = [];
    walkAst(program, (node) => {
        if (
            node.type === 'CallExpression' &&
            source.startsWith('voice(', node.start) &&
            node.end === source.indexOf(')', node.start) + 1
        ) {
            calls.push(node);
        }
    });
    expect(calls).toHaveLength(1);
    return isPlayedMono(calls[0], buildScopes(program));
}

test.each([
    'lead$0m: voice()',
    'lead$0m: voice().lpf(1).track()',
    'lead$0m: (voice() as any)!',
    'lead$0m: (v := voice()).lpf(1)',
    'lead$0m: on ? voice() : other()',
    'lead$0m: on ? other() : voice()',
    'const a = voice()\nlead$0m: a.lpf(1)',
    'const b = [a := voice()]\nlead$0m: a',
    'const a = voice()\nconst b = a\nlead$0m: b',
    'const a = voice()\nconst b = a\nconst c = b\nconst d = c\nlead$0m: d',
    'const a = voice()\nx: a\nlead$0m: a',
])('a mono track plays the voice in %j', (source) => {
    expect(playsVoiceMono(source)).toBe(true);
});

test.each([
    'lead: voice()',
    'lead$2: voice()',
    'lead$0m: voice() ? other() : another()',
    'lead$0m: other().amp(voice())',
    'lead$0m: [voice()]',
    'lead$0m: voice() + 1',
    'const a = voice()\nlead: a',
    'const a = [voice()]\nlead$0m: a',
    'const a = voice()\nlead$0m: other().amp(a)',
    'voice()\nlead$0m: other()',
])('no mono track plays the voice in %j', (source) => {
    expect(playsVoiceMono(source)).toBe(false);
});

test('a voice is followed through four names', () => {
    const names = (count: number) =>
        [
            'const n1 = voice()',
            ...Array.from(
                { length: count - 1 },
                (_, i) => `const n${i + 2} = n${i + 1}`,
            ),
            `lead$0m: n${count}`,
        ].join('\n');
    expect(playsVoiceMono(names(4))).toBe(true);
    expect(playsVoiceMono(names(5))).toBe(false);
});
