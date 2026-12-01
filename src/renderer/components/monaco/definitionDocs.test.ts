import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import type { ModuleSchema } from '@modular/core';
import { buildLibSource } from '../../../main/dsl/typescriptLibGen';
import { DOCS_ALIASES } from '../../../shared/dsl/typeDocs';
import { docsNames, docsTargetForDeclaration } from './definitionDocs';

const names = docsNames(schemas as ModuleSchema[]);
const target = (qualified: string) =>
    docsTargetForDeclaration(qualified, names);

describe('docsTargetForDeclaration', () => {
    test('a module, namespace, global or type opens its own docs', () => {
        expect(target('$sine')).toEqual({
            name: '$sine',
            symbolType: 'module',
        });
        expect(target('$delay')).toEqual({
            name: '$delay',
            symbolType: 'module',
        });
        expect(target('$mi')).toEqual({ name: '$mi', symbolType: 'namespace' });
        expect(target('$setTempo')).toEqual({
            name: '$setTempo',
            symbolType: 'global',
        });
        expect(target('Collection')).toEqual({
            name: 'Collection',
            symbolType: 'type',
        });
    });

    test("a chain method opens its module's docs", () => {
        expect(target('ModuleChain.lpf')).toEqual({
            name: '$lpf',
            symbolType: 'module',
        });
        expect(target('ModuleChainMi.chorus')).toEqual({
            name: '$mi.chorus',
            symbolType: 'module',
        });
        expect(target('RangedCollection.amp')).toEqual({
            name: '$amp',
            symbolType: 'module',
        });
    });

    test("a type's own method opens the type's docs", () => {
        expect(target('Pattern.fast')).toEqual({
            name: 'Pattern',
            symbolType: 'type',
        });
    });

    test('a name no docs cover opens nothing', () => {
        expect(target('__TrackBinding')).toBeNull();
        expect(target('ModuleChainNowhere.chorus')).toBeNull();
        expect(target('Internal.thing')).toBeNull();
    });
});

describe('every DSL name has docs', () => {
    /** Names the lib declares that are JavaScript's own or the DSL's internals. */
    const NOT_DSL = new Set(['Array', 'Console', 'console']);

    test('each top-level declaration of the DSL lib opens a docs entry', () => {
        const lib = buildLibSource(schemas);
        const declared = [
            ...lib.matchAll(
                /^(?:export )?(?:declare )?(?:function|const|let|type|interface|class|namespace) ([$\w]+)/gm,
            ),
        ].map((m) => m[1]);
        const undocumented = [...new Set(declared)].filter(
            (name) =>
                !name.startsWith('__') &&
                !NOT_DSL.has(name) &&
                target(name) === null,
        );
        expect(undocumented).toEqual([]);
    });

    test("each member of the DSL lib's namespaces opens a docs entry", () => {
        const lib = buildLibSource(schemas);
        const declared: string[] = [];
        let namespace: string | null = null;
        for (const line of lib.split('\n')) {
            const opened = /^export namespace ([$\w]+) \{/.exec(line);
            if (opened) {
                namespace = opened[1];
            } else if (line.startsWith('}')) {
                namespace = null;
            } else if (namespace) {
                const member =
                    /^ {2}(?:export )?(?:function|const|let|type|interface|class) ([$\w]+)/.exec(
                        line,
                    );
                if (member) {
                    declared.push(`${namespace}.${member[1]}`);
                }
            }
        }
        expect(declared.length).toBeGreaterThan(0);
        const undocumented = [...new Set(declared)].filter(
            (name) => target(name) === null,
        );
        expect(undocumented).toEqual([]);
    });

    test('a type entry exists for every target an alias names', () => {
        for (const alias of Object.values(DOCS_ALIASES)) {
            expect(target(alias.name), alias.name).not.toBeNull();
        }
    });

    test('variants, interfaces and video names open the entry that covers them', () => {
        expect(target('Poly')).toEqual({
            name: 'Poly<Signal>',
            symbolType: 'type',
        });
        expect(target('RangedBusSignal')).toEqual({
            name: 'BusSignal',
            symbolType: 'type',
        });
        expect(target('LpfOutputs')).toEqual({
            name: '$lpf',
            symbolType: 'module',
        });
        expect(target('$mi.ChorusOutputsOf')).toEqual({
            name: '$mi.chorus',
            symbolType: 'module',
        });
        expect(target('$tr808.HiHatOutputs')).toEqual({
            name: '$tr808.hiHat',
            symbolType: 'module',
        });
        expect(target('_clockOutputs')).toEqual({
            name: '$clock',
            symbolType: 'module',
        });
        expect(target('ModuleChainMi')).toEqual({
            name: '$mi',
            symbolType: 'namespace',
        });
        expect(target('$phase.mirror')).toEqual({
            name: 'PhaseWarp',
            symbolType: 'type',
        });
        expect(target('$v.osc')).toEqual({
            name: '$v.osc',
            symbolType: 'video',
        });
        expect(target('$v.video')).toEqual({
            name: '$v.video',
            symbolType: 'video',
        });
        expect(target('VideoFile')).toEqual({
            name: 'VideoFile',
            symbolType: 'type',
        });
        expect(target('VideoFile._playhead')).toEqual({
            name: 'VideoFile',
            symbolType: 'type',
        });
        expect(target('VideoFile.audio')).toEqual({
            name: 'VideoFile',
            symbolType: 'type',
        });
        expect(target('VideoFile.hsv')).toEqual({
            name: '.hsv',
            symbolType: 'video',
        });
        expect(target('$scopeXY')).toEqual({
            name: '$v.scopeXY',
            symbolType: 'video',
        });
        expect(target('VideoSignal.hsv')).toEqual({
            name: '.hsv',
            symbolType: 'video',
        });
        expect(target('Keyframe')).toEqual({
            name: 'Keyframe',
            symbolType: 'type',
        });
        expect(target('$input')).toEqual({
            name: '$input',
            symbolType: 'global',
        });
    });
});
