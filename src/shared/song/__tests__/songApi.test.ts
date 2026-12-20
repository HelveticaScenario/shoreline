import { readSongScript } from '@shoreline/lang';
import { describe, expect, test } from 'vitest';
import { allExamples, functionName } from '../../dsl/referenceDocs';
import {
    ALL_SONG_TYPES,
    NAMED_FUNCTIONS,
    SONG_API,
    SONG_ARRANGE,
    SONG_NAMES,
    songDocsText,
} from '../songApi';
import { songDeclarationAt, songDeclarations } from '../songDeclarations';
import { SONG_MIDI_API } from '../songMidiApi';

const FUNCTIONS = [SONG_ARRANGE, ...SONG_API, ...SONG_MIDI_API];
const TYPES = ALL_SONG_TYPES;

describe('the song API’s docs', () => {
    test.each(FUNCTIONS.map((fn) => [functionName(fn), fn] as const))(
        '%s has a summary, a description and examples',
        (_name, { docs }) => {
            const words = docs.summary.split(/\s+/).filter(Boolean).length;
            expect(words).toBeGreaterThanOrEqual(1);
            expect(words).toBeLessThanOrEqual(6);
            expect(docs.summary).not.toMatch(/[.\n]/);
            const sentences = docs.description
                .split(/[.!?](?:\s|$)/)
                .filter((s) => s.trim());
            expect(sentences.length).toBeGreaterThanOrEqual(1);
            expect(sentences.length).toBeLessThanOrEqual(3);
            expect(docs.description).not.toMatch(/```|^\s*#|\{@link/m);
            expect(docs.categories).toEqual(['song']);
            expect(allExamples(docs).length).toBeGreaterThan(0);
        },
    );

    test('documents each param its declarations name', () => {
        for (const fn of [...SONG_API, ...SONG_MIDI_API]) {
            for (const declaration of fn.declarations) {
                const list = /\((.*)\)/.exec(declaration)![1];
                const names = [...list.matchAll(/(?:\.\.\.)?(\w+)\??:/g)].map(
                    ([, name]) => name,
                );
                expect(Object.keys(fn.params).sort()).toEqual(names.sort());
            }
        }
    });

    test('every example is a song script', () => {
        const titles = new Set<string>();
        for (const fn of FUNCTIONS) {
            for (const { code, title } of allExamples(fn.docs)) {
                expect(titles.has(title), title).toBe(false);
                titles.add(title);
                const script = readSongScript(code);
                expect(script.syntaxError, title).toBeFalsy();
                expect(script.arrange, title).toBeTruthy();
                expect(script.imports, title).toEqual([]);
            }
        }
    });

    test('every type has a description beside its declaration', () => {
        for (const { declaration, description, name } of TYPES) {
            expect(declaration).toMatch(
                new RegExp(`^(type|interface) ${name}\\b`),
            );
            expect(description.trim()).not.toBe('');
        }
    });

    test('every name has its text for hovers and Docs links', () => {
        expect(new Set(SONG_NAMES).size).toBe(SONG_NAMES.length);
        for (const name of SONG_NAMES) {
            expect(songDocsText(name)).toContain(name);
        }
        expect(songDocsText('$sine')).toBeNull();
    });
});

describe('song.d.ts', () => {
    const declared = songDeclarations();

    test('declares each function and type once, after its JSDoc', () => {
        const names = declared.declarations.map(({ name }) => name);
        expect(names.sort()).toEqual(
            [
                ...NAMED_FUNCTIONS.filter(({ fn }) => fn !== SONG_ARRANGE).map(
                    ({ name }) => name,
                ),
                ...TYPES.map((t) => t.name),
            ].sort(),
        );
        for (const { end, name, start } of declared.declarations) {
            const text = declared.text.slice(start, end).trimStart();
            const own = name.replace(/^midi\./, '');
            expect(text.startsWith('/**')).toBe(true);
            expect(text).toMatch(
                new RegExp(
                    `(declare function ${own}\\(|^ +function ${own}\\(|type ${own} |interface ${own} )`,
                    'm',
                ),
            );
        }
    });

    test('declares the midi functions inside their namespace', () => {
        expect(declared.text).toMatch(
            /declare namespace midi \{\n(?: {4}.*\n|\n)+\}\n$/,
        );
        expect(declared.text).toMatch(
            /@param note .*\n {5}\* @param options .*\n[^]*function note\(/,
        );
    });

    test('documents params in the order they are declared', () => {
        expect(declared.text).toMatch(/@param ref .*\n \* @param options /);
    });

    test('names the declaration at an offset, and none between them', () => {
        for (const { end, name, start } of declared.declarations) {
            expect(songDeclarationAt(declared, start)).toBe(name);
            expect(songDeclarationAt(declared, end - 1)).toBe(name);
            expect(songDeclarationAt(declared, end)).toBeNull();
        }
    });

    test('carries no patch DSL', () => {
        expect(declared.text).not.toMatch(/declare \w+ \$/);
        expect(declared.text).not.toMatch(/\bimport\b|\bexport\b/);
    });
});
