import { describe, expect, test } from 'vitest';

import { extractControls, resolveControls } from '@shoreline/lang';
import { followControls } from '../followControls';

const SOURCE = `const filter = $cGroup('filter')
$slider('cutoff', '440hz', '100hz', '2000hz', filter)
$slider('q', 1, 0, 2)
$toggleBtn('on', true)
`;
const read = (source: string) => resolveControls(extractControls(source));

/** The controls of `before` after the code became `after`, unread. */
const follow = (before: string, after: string) =>
    followControls(read(before), before, after);

describe('controls follow', () => {
    test.each([
        ['nothing', SOURCE],
        ['code above', `// a comment\n${SOURCE}`],
        ['code between', SOURCE.replace("\n$slider('q", "\n// c\n$slider('q")],
        ['code below', `${SOURCE}$sine('c4').out()\n`],
        ['a number', SOURCE.replace(', 1, 0, 2', ', 1.75, 0, 2')],
        ['a frequency', SOURCE.replace('440hz', '880hz')],
        ['a toggle', SOURCE.replace('true', 'false')],
    ])('%s as reading the code again does', (_, after) => {
        expect(follow(SOURCE, after)).toEqual(read(after));
    });

    test('a value typed at the end of its literal', () => {
        const typed = SOURCE.replace(', 1, 0, 2', ', 12, 0, 2');
        expect(follow(SOURCE, typed)?.sliders[1].value).toBe(12);
    });

    test.each(['1 +', "'c", "'440hz'"])(
        'code, keeping the value while its literal is %s',
        (text) => {
            const after = SOURCE.replace(', 1, 0, 2', `, ${text}, 0, 2`);
            expect(follow(SOURCE, after)?.sliders[1].value).toBe(1);
        },
    );

    test('the start of a deletion their arguments begin in', () => {
        const start = SOURCE.indexOf('ider(');
        const after = SOURCE.slice(0, start) + SOURCE.slice(start + 5);
        expect(follow(SOURCE, after)?.sliders[0].argsStart).toBe(start);
    });

    test.each([
        ['deletes', SOURCE.slice(0, SOURCE.indexOf('$slider'))],
        ['replaces', `// ${SOURCE.replace('$toggleBtn', '$btn')}`],
    ])('no edit that %s the start of a call', (_, after) => {
        expect(follow(SOURCE, after)).toBeNull();
    });

    test('a toggle whose arguments are unfinished, keeping its state', () => {
        const broken = SOURCE.replace("'on', true", "'on', true +");
        const controls = resolveControls(extractControls(broken), read(SOURCE));
        expect(controls.buttons[0].incomplete).toBe(true);
        const after = broken.replace('true', 'false');
        expect(followControls(controls, broken, after)?.buttons[0].value).toBe(
            true,
        );
    });
});
