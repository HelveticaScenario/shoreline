import { describe, expect, it } from 'vitest';
import {
    buildPatchDocumentTree,
    loweredToPatch,
    lowerSlotsForRuntime,
    parseShoreline,
} from '../index';

const treeOf = (...lines: string[]) =>
    buildPatchDocumentTree(parseShoreline(lines.join('\n'), { cache: false }));

const loweredLines = (...lines: string[]) =>
    lowerSlotsForRuntime(treeOf(...lines)).code.split('\n');

/** Each slot's ID, and whether its text parses. */
const parsing = (...lines: string[]) =>
    treeOf(...lines).slots.map(({ broken, id }) => [id, broken === null]);

describe('buildPatchDocumentTree', () => {
    it('classifies slots and links each to the values it reads', () => {
        const tree = treeOf(
            'type Pitch = string',
            '$setTempo(128)',
            'const scale: Pitch = "c3(min)"',
            'const melody = $`0 4 7`.scale(scale)',
            'verb: $bus((mix) => mix.plate())',
            'drums: $group((mix) => mix.comp({ sidechain: bass }))',
            'kick$drums: $tr909.kick($`0 0 0 0`)',
            'bass: $saw(melody).track({ sends: [verb, 2] })',
        );
        expect(tree.slots.map((s) => [s.id, s.kind, s.deps.consts])).toEqual([
            ['type:Pitch', 'type', []],
            ['setting:$setTempo', 'globalSetting', []],
            ['const:scale', 'const', []],
            ['const:melody', 'const', ['const:scale']],
            ['track:verb', 'bus', []],
            ['track:drums', 'group', []],
            ['track:kick', 'track', []],
            ['track:bass', 'track', ['const:melody']],
        ]);
        expect(tree.transitiveHardDependencies('track:bass')).toEqual([
            'const:scale',
            'const:melody',
        ]);
    });

    it('gives each slot of a key its own ID', () => {
        const { slots } = treeOf(
            '$sine(1)',
            '$sine(2)',
            ')',
            'a: $saw(1)',
            ')',
        );
        expect(slots.map(({ id, key }) => [id, key])).toEqual([
            ['call:$sine', 'call:$sine'],
            ['call:$sine#1', 'call:$sine'],
            ['broken:0', 'broken'],
            ['track:a', 'track:a'],
            ['broken:1', 'broken'],
        ]);
    });

    it('declares the `var`s inside a statement', () => {
        const tree = treeOf(
            'if (true) { var note = "c4"; var lfo = $sine(0.5) }',
            'lead: $saw(note).lpf(lfo)',
        );
        expect(tree.byId.get('stmt:lfo,note')?.declaredNames).toEqual([
            'note',
            'lfo',
        ]);
        expect(tree.byId.get('track:lead')?.deps.consts).toEqual([
            'stmt:lfo,note',
        ]);
    });

    it('reads a value inside a callback, and not what else changes it', () => {
        const tree = treeOf(
            'const cfg = { cutoff: 800 }',
            'Object.assign(cfg, { cutoff: 1200 })',
            'verb: $bus((mix) => mix.lpf(cfg.cutoff))',
        );
        expect(tree.byId.get('stmt:cfg')?.kind).toBe('statement');
        expect(tree.byId.get('track:verb')?.deps.consts).toEqual(['const:cfg']);
    });

    it('makes a reader depend on every slot that declares the name', () => {
        const tree = treeOf(
            'enum E { A = 1 }',
            'enum E { B = 2 }',
            'k: $sine(E.A + E.B)',
        );
        expect(tree.byId.get('track:k')?.deps.consts).toEqual([
            'const:E',
            'const:E#1',
        ]);
        expect(tree.byId.get('const:E')?.deps.consts).toEqual([]);
    });

    it('gives the same tree for the same parse', () => {
        const parsed = parseShoreline('x: $saw("c2")', { cache: false });
        expect(buildPatchDocumentTree(parsed)).toBe(
            buildPatchDocumentTree(parsed),
        );
    });
});

describe('slot IDs', () => {
    it.each([
        ['cfg.a = 2', 'stmt:cfg'],
        ['delete cfg.a', 'stmt:cfg'],
        ['list.push(cfg)', 'stmt:list'],
        ['Object.assign(cfg, list)', 'stmt:cfg'],
        ['bump(cfg)', 'stmt:bump'],
        ['bump = () => { cfg.a = 2 }', 'stmt:bump'],
        ['[cfg.a, list[0]] = [1, 2]', 'stmt:cfg,list'],
        ['for (const x of list) { x }', 'stmt:list'],
        ['if (true) {}', 'stmt:top'],
    ])('names the statement `%s` %s', (statement, id) => {
        const { slots } = treeOf(
            'const cfg = { a: 1 }',
            'const list = [1]',
            'let bump = (x: unknown) => {}',
            statement,
        );
        expect(slots[3].id).toBe(id);
    });

    it('keeps the ID a broken setting, call or statement has once it parses', () => {
        expect(parsing('$setTempo(12')).toEqual([['setting:$setTempo', false]]);
        expect(parsing('console.log(')).toEqual([['call:console.log', false]]);
        expect(
            parsing('const cfg = { a: 1, b: 2 }', 'cfg.a = (', 'cfg.b = 2'),
        ).toEqual([
            ['const:cfg', true],
            ['stmt:cfg', false],
            ['stmt:cfg#1', true],
        ]);
    });

    it('keys a type-only statement without a name by what it is', () => {
        expect(treeOf(';', ';').slots.map((s) => s.id)).toEqual([
            'type:EmptyStatement',
            'type:EmptyStatement#1',
        ]);
    });

    it('takes an alias for what it stands for', () => {
        const kinds = treeOf(
            'namespace Types { export type T = 1 }',
            'namespace Values { export const v = 1 }',
            'import Again = Types',
            'import T = Again.T',
            'import v = Values.v',
        ).slots.map(({ id }) => id);
        expect(kinds).toEqual([
            'type:Types',
            'const:Values',
            'type:Again',
            'type:T',
            'const:v',
        ]);
    });
});

describe('slots beside broken text', () => {
    it('keeps text cut short apart from the statement below it', () => {
        expect(parsing('bass: $saw("c2").', 'lead: $sine("e4")')).toEqual([
            ['track:bass', false],
            ['track:lead', true],
        ]);
        expect(
            parsing('bass: $saw("c2").', 'const y = 1', 'lead: $sine(y)'),
        ).toEqual([
            ['track:bass', false],
            ['const:y', true],
            ['track:lead', true],
        ]);
        expect(
            parsing(
                'const freq = 440 +',
                'lead: $sine("e4")',
                'pad: $saw(freq)',
            ),
        ).toEqual([
            ['const:freq', false],
            ['track:lead', true],
            ['track:pad', true],
        ]);
    });

    it('keeps each of two broken tracks in a row its own slot', () => {
        expect(
            parsing('kick: $saw(', 'hat: $noise(.', 'bass: $sine(1)'),
        ).toEqual([
            ['track:kick', false],
            ['track:hat', false],
            ['track:bass', true],
        ]);
    });
});

describe('lowerSlotsForRuntime', () => {
    it('leaves out types and text that does not parse, and maps the rest back', () => {
        const lines = [
            '$setTempo(128)',
            'type T = string',
            'const broken = $sine(',
            'const root = "c2"',
            'bass: $saw(root).lpf(800)',
        ];
        const lowered = lowerSlotsForRuntime(treeOf(...lines));
        expect(lowered.code.split('\n')).toEqual([
            '__sl_in("$setTempo", () => ($setTempo(128)));',
            'const root = __sl_in("root", () => ("c2"));',
            'const __sl_t0 = __sl_track(0, __sl_in("bass", () => ($saw(root).lpf(800))));',
        ]);
        expect(
            loweredToPatch(
                lowered.spanMap,
                lowered.trackCallSpans,
                lowered.code.indexOf('$saw(root)'),
            ),
        ).toBe(lines.join('\n').indexOf('$saw(root)'));
    });

    it('builds the modules of each declared name in its own scope', () => {
        expect(loweredLines('const x = 1, y = $saw(2).lpf(400)')).toEqual([
            'const x = __sl_in("x", () => (1)), y = __sl_in("y", () => ($saw(2).lpf(400)));',
        ]);
    });

    it('keeps the scope of a destructuring declaration around its defaults', () => {
        expect(loweredLines('const { a = $sine(1), b } = o')).toEqual([
            '__sl_enter("a");',
            'const { a = $sine(1), b } = o;',
            '__sl_leave();',
        ]);
    });

    it('writes other statements as they are, in their scope', () => {
        expect(
            loweredLines(
                'function f() { return 1 }',
                'class C {}',
                'enum E { A }',
                'if (true) { var n = $sine(1) }',
            ),
        ).toEqual([
            'function f() { return 1 };',
            'class C {};',
            '__sl_enter("E");',
            'enum E { A };',
            '__sl_leave();',
            '__sl_enter("stmt:n");',
            'if (true) { var n = $sine(1) };',
            '__sl_leave();',
        ]);
    });
});
