import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { configureJsonBuffers } from '../jsonBuffers';

const URI = 'file:///Users/me/Library/keybindings.json';

interface Worker {
    doValidation(uri: string): Promise<{ message: string }[]>;
    doComplete(
        uri: string,
        position: { line: number; character: number },
    ): Promise<{ items: { label: string; insertText?: string }[] }>;
}

let createWorker: (uri: string, text: string) => Worker;

beforeAll(async () => {
    // The editor's JSON worker is one of its package's inner files.
    const folder = path.dirname(
        createRequire(import.meta.url).resolve(
            '@codingame/monaco-vscode-standalone-json-language-features',
        ),
    );
    const { JSONWorker } = await import(
        /* @vite-ignore */ path.join(folder, 'jsonWorker.js')
    );
    const setDiagnosticsOptions = vi.fn();
    configureJsonBuffers({
        json: { jsonDefaults: { setDiagnosticsOptions } },
    } as unknown as Monaco);
    const languageSettings = setDiagnosticsOptions.mock.calls[0][0];
    createWorker = (uri, text) =>
        new JSONWorker(
            {
                getMirrorModels: () => [
                    {
                        getValue: () => text,
                        uri: { toString: () => uri },
                        version: 1,
                    },
                ],
            },
            { languageId: 'json', languageSettings },
        );
});

const problems = async (text: string, uri = URI) =>
    (await createWorker(uri, text).doValidation(uri)).map((d) => d.message);

describe('keybindings.json', () => {
    test('takes what Main reads: comments, trailing commas, removals and args', async () => {
        expect(
            await problems(`// mine
[
    { "key": "cmd+k", "command": "shoreline.save", "when": "editorFocus" },
    { "key": "cmd+j", "command": null },
    { "key": "cmd+l", "command": "cursorMove", "args": { "to": "left" } },
]`),
        ).toEqual([]);
    });

    test.each([
        ['{}', 'array'],
        ['[{ "key": "cmd+k" }]', 'command'],
        ['[{ "command": "shoreline.save" }]', 'key'],
        ['[{ "key": "", "command": null }]', 'shorter'],
        ['[{ "key": "cmd+k", "command": 1 }]', 'Incorrect type'],
        ['[{ "key": "cmd+k", "command": "a", "when": true }]', 'string'],
    ])('flags %s', async (text, word) => {
        const found = await problems(text);
        expect(found).toHaveLength(1);
        expect(found[0]).toContain(word);
    });

    test('offers the properties of a binding, opening a string for its command', async () => {
        const { items } = await createWorker(URI, '[{  }]').doComplete(URI, {
            character: 3,
            line: 0,
        });
        expect(items.map((item) => item.label).sort()).toEqual([
            'args',
            'command',
            'key',
            'when',
        ]);
        expect(items.find((item) => item.label === 'command')?.insertText).toBe(
            '"command": "$1"',
        );
    });

    test('leaves the command ids to the editor', async () => {
        const text = '[{ "command": "" }]';
        for (const character of [14, 15]) {
            const { items } = await createWorker(URI, text).doComplete(URI, {
                character,
                line: 0,
            });
            expect(items).toEqual([]);
        }
    });

    test('no other JSON file is held to it', async () => {
        expect(await problems('{}', 'file:///Users/me/data.json')).toEqual([]);
    });
});
