import { describe, expect, it } from 'vitest';
import {
    buildPatchDocumentTree,
    loweredToPatch,
    lowerSlotsForRuntime,
    parseShoreline,
    unrunnableForms,
} from '../index';

function treeOf(source: string) {
    const parsed = parseShoreline(source, { cache: false });
    return buildPatchDocumentTree(parsed);
}

describe('buildPatchDocumentTree', () => {
    it('classifies top-level slots and wires hard vs symbolic dependencies', () => {
        const src = [
            'type Pitch = string',
            '$setTempo(128)',
            'const scale: Pitch = "c3(min)"',
            'const melody = $`0 4 7`.scale(scale)',
            'verb: $bus((mix) => mix.plate())',
            'drums: $group((mix) => mix.comp({ sidechain: bass }))',
            'kick$drums: $tr909.kick($`0 0 0 0`)',
            'bass: $saw(melody).track({ sends: [verb, 2] })',
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.slots.map((s) => [s.id, s.kind, s.validity])).toEqual([
            ['type:Pitch', 'type', 'valid'],
            ['setting:$setTempo', 'globalSetting', 'valid'],
            ['const:scale', 'const', 'valid'],
            ['const:melody', 'const', 'valid'],
            ['track:verb', 'bus', 'valid'],
            ['track:drums', 'group', 'valid'],
            ['track:kick', 'track', 'valid'],
            ['track:bass', 'track', 'valid'],
        ]);

        expect(tree.byId.get('const:scale')?.deps.types).toEqual([
            'type:Pitch',
        ]);
        expect(tree.byId.get('const:melody')?.deps.consts).toEqual([
            'const:scale',
        ]);
        expect(tree.byId.get('track:bass')?.deps.consts).toEqual([
            'const:melody',
        ]);
        expect(tree.byId.get('track:bass')?.deps.busSends).toEqual([
            'track:verb',
        ]);
        expect(tree.byId.get('track:kick')?.deps.groupParent).toBe(
            'track:drums',
        );
        expect(tree.byId.get('track:drums')?.deps.trackTaps).toEqual([
            'track:bass',
        ]);

        expect(tree.transitiveHardDependents('const:scale')).toEqual([
            'const:melody',
            'track:bass',
        ]);
        expect(tree.transitiveHardDependencies('track:bass')).toEqual([
            'const:scale',
            'const:melody',
        ]);
    });

    it('propagates upstream syntax errors through hard const dependencies while leaving unrelated tracks valid', () => {
        const src = [
            'const lfo = $sine(',
            'const cutoff = lfo.range(200, 2000)',
            'lead: $saw("c4").lpf(cutoff)',
            'bass: $saw("c2")',
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.byId.get('const:lfo')?.validity).toBe('syntax_error');
        expect(tree.byId.get('const:cutoff')?.validity).toBe('upstream_error');
        expect(tree.byId.get('const:cutoff')?.upstreamBlockers).toEqual([
            'const:lfo',
        ]);
        expect(tree.byId.get('track:lead')?.validity).toBe('upstream_error');
        expect(tree.byId.get('track:lead')?.upstreamBlockers).toEqual([
            'const:lfo',
        ]);
        expect(tree.byId.get('track:bass')?.validity).toBe('valid');
    });

    it('isolates mid-edit dot/operator errors right above another column-0 track', () => {
        const dotCase = ['bass: $saw("c2").', 'lead: $sine("e4")'].join('\n');
        const dotTree = treeOf(dotCase);
        expect(dotTree.byId.get('track:bass')?.validity).toBe('syntax_error');
        expect(dotTree.byId.get('track:lead')?.validity).toBe('valid');

        const dotBeforeConst = [
            'bass: $saw("c2").',
            'const y = 1',
            'lead: $sine(y)',
        ].join('\n');
        const constTree = treeOf(dotBeforeConst);
        expect(constTree.byId.get('track:bass')?.validity).toBe('syntax_error');
        expect(constTree.byId.get('const:y')?.validity).toBe('valid');
        expect(constTree.byId.get('track:lead')?.validity).toBe('valid');

        const opCase = [
            'const freq = 440 +',
            'lead: $sine("e4")',
            'pad: $saw(freq)',
        ].join('\n');
        const opTree = treeOf(opCase);
        expect(opTree.byId.get('const:freq')?.validity).toBe('syntax_error');
        expect(opTree.byId.get('track:lead')?.validity).toBe('valid');
        expect(opTree.byId.get('track:pad')?.validity).toBe('upstream_error');
        expect(opTree.byId.get('track:pad')?.upstreamBlockers).toEqual([
            'const:freq',
        ]);
    });

    it('does not block tracks that symbolically tap a broken sibling track', () => {
        const src = [
            'kick: $tr909.kick(',
            'bass: $saw("c2").comp({ sidechain: kick })',
        ].join('\n');
        const tree = treeOf(src);
        expect(tree.byId.get('track:kick')?.validity).toBe('syntax_error');
        expect(tree.byId.get('track:bass')?.validity).toBe('valid');
        expect(tree.byId.get('track:bass')?.deps.trackTaps).toEqual([
            'track:kick',
        ]);
    });

    it('includes leading // @collapsed directives in fullSpan', () => {
        const src = ['// @collapsed', 'bass: $saw("c2")'].join('\n');
        const tree = treeOf(src);
        const bass = tree.byId.get('track:bass')!;
        expect(bass.fullSpan.start).toBe(0);
        expect(bass.span.start).toBe('// @collapsed\n'.length);
    });
});

describe('lowerSlotsForRuntime', () => {
    it('lowers only valid slots wrapped in __sl_slot and preserves SpanMap offsets back to source', () => {
        const src = [
            '$setTempo(128)',
            'const broken = $sine(',
            'const root = "c2"',
            'badLead: $saw(broken)',
            'bass: $saw(root).lpf(800)',
        ].join('\n');

        const tree = treeOf(src);
        const lowered = lowerSlotsForRuntime(tree);

        expect(
            [...lowered.code.matchAll(/__sl_slot\("([^"]+)"/g)].map(
                ([, id]) => id,
            ),
        ).toEqual(['setting:$setTempo', 'const:root', 'track:bass']);
        expect(lowered.code).not.toContain('broken');
        expect(lowered.code).not.toContain('badLead');
        expect(lowered.code).toContain('__sl_slot("setting:$setTempo"');
        expect(lowered.code).toContain('__sl_slot("const:root"');
        expect(lowered.code).toContain('__sl_slot("track:bass"');
        expect(lowered.trackCallSpans).toHaveLength(1);
        expect(lowered.trackCallSpans[0].label.name).toBe('bass');

        // Verify SpanMap maps `$saw(root)` inside lowered code back to exact source offset.
        const sawInLowered = lowered.code.indexOf('$saw(root)');
        const sawInSource = src.indexOf('$saw(root)');
        expect(sawInLowered).toBeGreaterThan(-1);
        expect(
            loweredToPatch(
                lowered.spanMap,
                lowered.trackCallSpans,
                sawInLowered,
            ),
        ).toBe(sawInSource);
    });

    it('tracks function, let, destructuring, loops, and indirect mutation edges while keeping unrelated tracks isolated', () => {
        const src = [
            'const cfg = { cutoff: 800 }',
            'function bump() { cfg.cutoff = 1200 }',
            'bump()',
            'const [a, b] = ["c2", "g2"]',
            'let gain = 3',
            'if (gain < 4) { gain = 4 }',
            "keys: $enosc('c').lpf(cfg.cutoff)",
            'bass: $saw(a).amp(gain)',
            "solo: $sine('e4')",
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.validation.diagnostics).toEqual([]);
        expect(tree.byId.get('const:cfg')?.validity).toBe('valid');
        expect(tree.byId.get('const:bump')?.validity).toBe('valid');
        expect(tree.byId.get('stmt:bump')?.kind).toBe('statement');
        expect(tree.byId.get('const:a,b')?.declaredNames).toEqual(['a', 'b']);

        // `track:keys` depends on BOTH `const:cfg` AND `stmt:bump` (which calls `bump()`, mutating `cfg`),
        // and NOT on uncalled function definitions!
        expect(tree.byId.get('track:keys')?.deps.consts).toEqual(
            expect.arrayContaining(['const:cfg', 'stmt:bump']),
        );
        // `track:bass` depends on `const:a,b`, `const:gain`, AND `stmt:gain` (`if` mutating `gain`)!
        expect(tree.byId.get('track:bass')?.deps.consts).toEqual(
            expect.arrayContaining(['const:a,b', 'const:gain', 'stmt:gain']),
        );
        // `track:solo` is completely independent!
        expect(tree.byId.get('track:solo')?.deps.consts).toEqual([]);
    });

    it('handles uncalled mutators, Shoreline callbacks ($bus/$super), Object.assign, and DSP .add() accurately', () => {
        const src = [
            'const cfg = { cutoff: 800 }',
            'function unused() { cfg.cutoff = 100 }',
            'Object.assign(cfg, { cutoff: 1200 })',
            'const lfo = $lfo(2)',
            'const shifted = lfo.add(2)',
            'verb: $bus((mix) => mix.lpf(cfg.cutoff))',
            "bass: $saw('c2').lpf(lfo)",
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.validation.diagnostics).toEqual([]);
        // `Object.assign` is a statement slot anchored to `cfg` (not a void globalCall).
        expect(tree.byId.get('stmt:cfg')?.kind).toBe('statement');
        // `verb` reads `cfg` inside `$bus` callback -> depends on `const:cfg` and `stmt:cfg`, NOT `const:unused`!
        expect(tree.byId.get('track:verb')?.deps.consts).toContain('const:cfg');
        expect(tree.byId.get('track:verb')?.deps.consts).toContain('stmt:cfg');
        expect(tree.byId.get('track:verb')?.deps.consts).not.toContain(
            'const:unused',
        );
        // DSP `.add(2)` is pure -> `bass` reading `lfo` does NOT falsely depend on `const:shifted`!
        expect(tree.byId.get('track:bass')?.deps.consts).not.toContain(
            'const:shifted',
        );
    });

    it('registers hoisted nested root vars, tracks reassigned let fnEffects, and wraps nestedVars + enum/namespace safely', () => {
        const src = [
            'const cfg = { cutoff: 800 }',
            'let bump: () => void',
            'bump = () => { cfg.cutoff = 1200 }',
            'bump()',
            'if (true) { var leadNote = "c4"; var lfo = $sine(0.5) }',
            'enum Gain { Lo = 1, Hi = 2 }',
            'namespace N { export const mul = 0.5 }',
            'keys: $saw("c3").lpf(cfg.cutoff).amp(Gain.Lo * N.mul)',
            'lead: $saw(leadNote).lpf(lfo)',
            'solo: $sine("e4")',
        ].join('\n');

        const tree = treeOf(src);
        expect(tree.validation.diagnostics).toEqual([]);

        // Hoisted `var` inside top-level `if` registers declaredNames + hardDeps
        const ifSlot = tree.byId.get('stmt:leadNote,lfo');
        expect(ifSlot?.kind).toBe('statement');
        expect(ifSlot?.declaredNames).toEqual(['leadNote', 'lfo']);
        expect(tree.byId.get('track:lead')?.deps.consts).toContain(
            'stmt:leadNote,lfo',
        );

        // Reassigned `let bump = () => { cfg.cutoff = 1200 }` propagates mutation through `bump()`
        const callBumpSlot = tree.byId.get('stmt:bump#1');
        expect(callBumpSlot?.mutatedConsts).toContain('const:cfg');
        expect(tree.byId.get('track:keys')?.deps.consts).toEqual(
            expect.arrayContaining([
                'const:cfg',
                'stmt:bump#1',
                'const:Gain',
                'const:N',
            ]),
        );
        expect(tree.byId.get('track:solo')?.deps.consts).toEqual([]);

        // Lowered runtime wraps nestedVars with `__sl_in(slot.id, ...)` and wraps enum/namespace in `__sl_slot`
        const lowered = lowerSlotsForRuntime(tree);
        expect(lowered.code).toContain(
            '__sl_slot("stmt:leadNote,lfo", "statement"',
        );
        expect(lowered.code).toContain('__sl_in("stmt:leadNote,lfo"');
        expect(lowered.code).toContain('__sl_slot("const:Gain", "const"');
        expect(lowered.code).toContain('__sl_slot("const:N", "const"');
    });
});

describe('slot identity and mutation edges', () => {
    it('keeps the ID a broken setting, call or statement has once it parses', () => {
        const ids = (...lines: string[]) =>
            treeOf(lines.join('\n')).slots.map((s) => [s.id, s.validity]);
        expect(ids('$setTempo(12')).toEqual([
            ['setting:$setTempo', 'syntax_error'],
        ]);
        expect(ids('console.log(')).toEqual([
            ['call:console.log', 'syntax_error'],
        ]);
        expect(
            ids('const cfg = { a: 1, b: 2 }', 'cfg.a = (', 'cfg.b = 2'),
        ).toEqual([
            ['const:cfg', 'valid'],
            ['stmt:cfg', 'syntax_error'],
            ['stmt:cfg#1', 'valid'],
        ]);
    });

    it('keys a type-only statement without a name by what it is', () => {
        expect(treeOf(';\n;').slots.map((s) => s.id)).toEqual([
            'type:EmptyStatement',
            'type:EmptyStatement#1',
        ]);
    });

    it('runs a function named as a value, so its reads count', () => {
        const tree = treeOf(
            [
                'const cfg = { a: 1 }',
                'function v() { return $saw(cfg.a) }',
                'cfg.a = 2',
                'x: $mix([1].map(v))',
            ].join('\n'),
        );
        expect(tree.byId.get('const:v')?.hoisted).toBe(true);
        expect(tree.byId.get('track:x')?.deps.consts).toEqual(
            expect.arrayContaining(['const:v', 'stmt:cfg']),
        );
    });

    it('writes through a binding declared from another', () => {
        const tree = treeOf(
            [
                'const cfg = { a: 1 }',
                'const o = cfg',
                'o.a = 2',
                'x: $saw(cfg.a)',
            ].join('\n'),
        );
        expect(tree.byId.get('stmt:o')?.mutatedConsts).toEqual(
            expect.arrayContaining(['const:o', 'const:cfg']),
        );
        expect(tree.byId.get('track:x')?.deps.consts).toContain('stmt:o');
    });

    it('does not count a value handed to a method as written', () => {
        const tree = treeOf(
            [
                'const lfo = $sine(1)',
                'const d = $deferred()',
                'd.set(lfo)',
                'x: $saw(lfo)',
            ].join('\n'),
        );
        expect(tree.byId.get('track:x')?.deps.consts).toEqual(['const:lfo']);
    });

    it('gives the same tree for the same parse', () => {
        const parsed = parseShoreline('x: $saw("c2")', { cache: false });
        expect(buildPatchDocumentTree(parsed)).toBe(
            buildPatchDocumentTree(parsed),
        );
    });

    it('holds a slot calling a function whose upstream failed at run time', () => {
        const lowered = lowerSlotsForRuntime(
            treeOf(
                [
                    'const cfg = { a: 1 }',
                    'function v() { return cfg.a }',
                    'x: $saw(v())',
                ].join('\n'),
            ),
        );
        expect(lowered.code).toContain(
            'function v() { return cfg.a }\n__sl_slot("const:v", "const", ["const:cfg"], () => {});',
        );
    });
});

describe('slots beside broken text', () => {
    it('keeps each of two broken tracks in a row its own slot', () => {
        const tree = treeOf(
            ['kick: $saw(', 'hat: $noise(.', 'bass: $sine(1)'].join('\n'),
        );
        expect(tree.slots.map((s) => [s.id, s.validity])).toEqual([
            ['track:kick', 'syntax_error'],
            ['track:hat', 'syntax_error'],
            ['track:bass', 'valid'],
        ]);
    });

    it('refuses a statement that breaks a grammar rule wherever else the text is broken', () => {
        const parsed = parseShoreline(
            'class A { abstract m(): void }\nk: $sine(1)\nb: $saw(',
            { cache: false },
        );
        const tree = buildPatchDocumentTree(parsed, {
            extraDiagnostics: unrunnableForms(parsed),
        });
        expect(tree.byId.get('const:A')?.validity).toBe('validation_error');
        expect(tree.byId.get('track:k')?.validity).toBe('valid');
    });
});

describe('names declared by more than one slot', () => {
    it('makes a reader depend on every slot that declares the name', () => {
        const tree = treeOf(
            [
                'enum E { A = 1 }',
                'enum E { B = 2 }',
                'k: $sine(E.A + E.B)',
            ].join('\n'),
        );
        expect(tree.byId.get('track:k')?.deps.consts).toEqual([
            'const:E',
            'const:E#1',
        ]);
    });

    it('refuses only the declarations JavaScript refuses again', () => {
        const validity = (source: string) => {
            const parsed = parseShoreline(source, { cache: false });
            return buildPatchDocumentTree(parsed, {
                extraDiagnostics: unrunnableForms(parsed),
            }).slots.map((slot) => [slot.id, slot.validity]);
        };
        expect(validity('enum E { A = 1 }\nenum E { B = 2 }')).toEqual([
            ['const:E', 'valid'],
            ['const:E#1', 'valid'],
        ]);
        expect(validity('var v = 1\nvar v = 2')).toEqual([
            ['const:v', 'valid'],
            ['const:v#1', 'valid'],
        ]);
        expect(validity('const a = 1\nclass a {}')).toEqual([
            ['const:a', 'valid'],
            ['const:a#1', 'validation_error'],
        ]);
    });

    it('holds a reader when a later declaration of its name fails', () => {
        const tree = treeOf(
            ['const a = 1', 'const a = $sine(', 'k: $sine(a)'].join('\n'),
        );
        expect(tree.byId.get('track:k')?.validity).toBe('upstream_error');
    });
});

describe('lowering declarations', () => {
    it('lowers a `:=` in a top-level destructuring default', () => {
        const tree = treeOf(
            ['const { a = (f := 3) + f } = {}', 'k: $sine(a)'].join('\n'),
        );
        const { code } = lowerSlotsForRuntime(tree);
        expect(code).not.toContain(':=');
        expect(code).toContain('let f;');
    });

    it('builds the modules of each declared name in its own scope', () => {
        const { code } = lowerSlotsForRuntime(
            treeOf('const x = 1, y = $saw(2).lpf(400)'),
        );
        expect(code).toContain('__sl_in("x", () => { (x = (1)); });');
        expect(code).toContain(
            '__sl_in("y", () => { (y = ($saw(2).lpf(400))); });',
        );
    });
});
