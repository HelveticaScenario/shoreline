import { describe, expect, test } from 'vitest';
import type { Monaco } from '../../hooks/useCustomMonaco';
import {
    registerKeybindingsDiagnostics,
    validateWhenClauses,
} from './keybindingsDiagnostics';

describe('validateWhenClauses', () => {
    test('no diagnostics for supported operators', () => {
        const text = `[
  { "key": "ctrl+a", "command": "a", "when": "editorTextFocus && !editorReadonly" },
  { "key": "ctrl+b", "command": "b", "when": "foo == bar || baz != qux" },
  { "key": "ctrl+c", "command": "c", "when": "(a || b) && c" }
]`;
        expect(validateWhenClauses(text)).toEqual([]);
    });

    test('no diagnostics for empty, true, or absent clauses', () => {
        const text = `[
  { "key": "ctrl+a", "command": "a", "when": "" },
  { "key": "ctrl+b", "command": "b", "when": "true" },
  { "key": "ctrl+c", "command": "c" }
]`;
        expect(validateWhenClauses(text)).toEqual([]);
    });

    test.each(['name =~ test', 'count < 3', 'lang in supported'])(
        'flags the unsupported operator in %s and reports the supported set',
        (when) => {
            const text = `[{ "key": "ctrl+a", "command": "a", "when": "${when}" }]`;
            const diags = validateWhenClauses(text);
            expect(diags).toHaveLength(1);
            expect(diags[0].message).toContain('Supported operators');
            // Offset and length cover the quoted `when` value.
            const slice = text.slice(
                diags[0].offset,
                diags[0].offset + diags[0].length,
            );
            expect(slice).toBe(`"${when}"`);
        },
    );

    test('reports only the invalid clause among several entries', () => {
        const text = `[
  { "key": "ctrl+a", "command": "a", "when": "editorTextFocus" },
  { "key": "ctrl+b", "command": "b", "when": "x =~ y" },
  { "key": "ctrl+c", "command": "c", "when": "a && b" }
]`;
        const diags = validateWhenClauses(text);
        expect(diags).toHaveLength(1);
        const slice = text.slice(
            diags[0].offset,
            diags[0].offset + diags[0].length,
        );
        expect(slice).toBe('"x =~ y"');
    });

    test('does not throw on malformed / partially-typed JSON', () => {
        expect(() => validateWhenClauses('[{ "when": "a =~ b"')).not.toThrow();
    });
});

const WARNING = 4;
const BAD = `[{ "key": "ctrl+a", "command": "a", "when": "a =~ b" }]`;

/** One-line models in a fake monaco that records the markers set on each path. */
function fakeEditor() {
    const markers = new Map<string, { message: string; severity: number }[]>();
    const created: ((model: unknown) => void)[] = [];
    const models: ReturnType<typeof model>[] = [];
    const model = (path: string, text: string) => {
        const edits: (() => void)[] = [];
        return {
            uri: { path },
            getValue: () => text,
            getPositionAt: (offset: number) => ({
                lineNumber: 1,
                column: offset + 1,
            }),
            onDidChangeContent: (listener: () => void) => {
                edits.push(listener);
                return { dispose: () => edits.splice(0) };
            },
            edit(next: string) {
                text = next;
                edits.forEach((listener) => listener());
            },
        };
    };
    const monaco = {
        MarkerSeverity: { Warning: WARNING },
        editor: {
            getModels: () => models,
            onDidCreateModel: (listener: (model: unknown) => void) => {
                created.push(listener);
                return { dispose: () => created.splice(0) };
            },
            setModelMarkers: (
                target: { uri: { path: string } },
                _owner: string,
                set: { message: string; severity: number }[],
            ) => markers.set(target.uri.path, set),
        },
    };
    return {
        monaco: monaco as unknown as Monaco,
        markers,
        open(path: string, text: string) {
            const m = model(path, text);
            models.push(m);
            created.forEach((listener) => listener(m));
            return m;
        },
    };
}

describe('registerKeybindingsDiagnostics', () => {
    test('warns on a bad clause in keybindings.json and leaves other JSON alone', () => {
        const fake = fakeEditor();
        fake.open('/keybindings.json', BAD);
        const registration = registerKeybindingsDiagnostics(fake.monaco);
        fake.open('/config.json', BAD);

        expect(fake.markers.get('/keybindings.json')).toEqual([
            expect.objectContaining({ severity: WARNING }),
        ]);
        expect(fake.markers.has('/config.json')).toBe(false);
        registration.dispose();
    });

    test('follows edits to a keybindings buffer opened later', () => {
        const fake = fakeEditor();
        const registration = registerKeybindingsDiagnostics(fake.monaco);
        const keybindings = fake.open('/Users/x/keybindings.json', '[]');
        expect(fake.markers.get('/Users/x/keybindings.json')).toEqual([]);

        keybindings.edit(BAD);
        expect(fake.markers.get('/Users/x/keybindings.json')).toHaveLength(1);
        registration.dispose();
    });

    test('dispose clears the markers', () => {
        const fake = fakeEditor();
        fake.open('/keybindings.json', BAD);
        registerKeybindingsDiagnostics(fake.monaco).dispose();

        expect(fake.markers.get('/keybindings.json')).toEqual([]);
    });
});
