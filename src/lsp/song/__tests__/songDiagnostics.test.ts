import { describe, expect, test } from 'vitest';
import { shown } from '../../__tests__/cursorText';
import { songScriptDiagnostics } from '../songDiagnostics';

const found = (text: string) =>
    songScriptDiagnostics(text).map(({ message, range }) => ({
        at: shown(text, range),
        message,
    }));

describe('songScriptDiagnostics', () => {
    test('a script with a top-level scope and arrange has none', () => {
        expect(
            found(
                "scope('bass');\nexport async function arrange() {\n    await cue('a', { bars: 4 });\n}\n",
            ),
        ).toEqual([]);
    });

    test('asks for arrange at the start of a script without it', () => {
        expect(found('const x = 1;\n')).toEqual([
            {
                at: '0:0 ',
                message:
                    'A song script exports `async function arrange()`, which plays the song.',
            },
        ]);
    });

    test('flags each import and each scope inside a function', () => {
        const text =
            "import { a } from './a';\nexport async function arrange() {\n    scope('bass');\n}\n";
        expect(found(text).map(({ at }) => at)).toEqual([
            "0:0 import { a } from './a';",
            "2:4 scope('bass')",
        ]);
    });

    test('leaves a script that does not parse to the type checker', () => {
        expect(found('export async function arrange( {')).toEqual([]);
    });
});
