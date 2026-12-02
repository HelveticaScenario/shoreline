import { describe, expect, test } from 'vitest';
import {
    WORKSPACE_PATH_MIME,
    installWorkspacePathDrop,
    quotePath,
    stringLiteralAt,
} from './workspacePathDrop';

describe('stringLiteralAt & quotePath', () => {
    test('finds string literal spans while skipping comments and regexes', () => {
        const span = stringLiteralAt("$sampler('/wavs/kick.wav', 5)", 14);
        expect(span).toEqual({
            closed: true,
            contentEnd: 25,
            contentStart: 11,
            quote: "'",
        });
        expect(stringLiteralAt('$sine(/)', 8)).toBeNull();
    });

    test('picks an alternate quote when preferred appears in the path', () => {
        expect(quotePath("/don't.wav", "'")).toBe(`"/don't.wav"`);
        expect(quotePath(`/it's "x".wav`, "'")).toBe('`/it\'s "x".wav`');
    });
});

describe('dropping a workspace path', () => {
    function dropOnto(line: string, column: number, path = '/wavs/kick.wav') {
        const listeners: Record<string, (e: DragEvent) => void> = {};
        let current = line;
        const editor = {
            executeEdits: (
                _source: string,
                edits: {
                    range: { startColumn: number; endColumn: number };
                    text: string;
                }[],
            ) => {
                const [{ range, text }] = edits;
                current =
                    current.slice(0, range.startColumn - 1) +
                    text +
                    current.slice(range.endColumn - 1);
            },
            focus: () => {},
            getContainerDomNode: () => ({
                addEventListener: (
                    type: string,
                    fn: (e: DragEvent) => void,
                ) => {
                    listeners[type] = fn;
                },
                removeEventListener: () => {},
            }),
            getModel: () => ({ getLineContent: () => current }),
            getTargetAtClientPoint: () => ({
                position: { column, lineNumber: 1 },
            }),
            setPosition: () => {},
        };
        installWorkspacePathDrop(editor as never, () => "'");
        const event = {
            clientX: 0,
            clientY: 0,
            dataTransfer: {
                getData: () => path,
                types: [WORKSPACE_PATH_MIME],
            },
            preventDefault: () => {},
            stopPropagation: () => {},
        } as unknown as DragEvent;
        listeners.drop(event);
        return current;
    }

    test('onto a string literal, replaces its contents', () => {
        expect(dropOnto("$sampler('/wavs/old.wav', 5)", 14)).toBe(
            "$sampler('/wavs/kick.wav', 5)",
        );
    });

    test('onto a literal, a path holding its quote switches quotes', () => {
        expect(dropOnto("$sampler('/old.wav', 5)", 13, "/don't.wav")).toBe(
            `$sampler("/don't.wav", 5)`,
        );
    });

    test('onto a double-quoted literal, the preferred quote wins', () => {
        expect(dropOnto(`$sampler("/old.wav", 5)`, 13)).toBe(
            "$sampler('/wavs/kick.wav', 5)",
        );
    });

    test('a path holding both plain quotes drops as a template literal', () => {
        expect(dropOnto(`$sampler("/old.wav", 5)`, 13, `/it's "x".wav`)).toBe(
            '$sampler(`/it\'s "x".wav`, 5)',
        );
    });

    test('elsewhere, inserts a quoted path', () => {
        expect(dropOnto('$sampler(, 5)', 10)).toBe(
            "$sampler('/wavs/kick.wav', 5)",
        );
    });
});
