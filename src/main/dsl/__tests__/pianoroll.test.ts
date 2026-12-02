import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { RECEIVER_SLOT } from '../../../shared/dsl/outputResolutionRule';
import { type DSLExecutionResult, executePatchScript } from '../executor';

function exec(source: string): DSLExecutionResult {
    return executePatchScript(source, schemas, {
        sampleRate: 48_000,
        workspaceRoot: '/workspace',
    });
}

function moduleOf(result: DSLExecutionResult, id: string) {
    return result.patch.modules.find((m) => m.id === id)!;
}

describe('.pianoroll()', () => {
    test('a pattern draws its own baked notes, chords named', () => {
        const source =
            "lead: $saw($`<c3:M7 a2:m7 d3:m9 g2:7^1>`.pianoroll({ color: 'rainbow' }))";
        const result = exec(source);
        expect(result.pianorolls).toHaveLength(1);
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.color).toBe('rainbow');
        expect(roll.history).toBe(4);
        expect(roll.lanes).toBe(5);
        expect(moduleOf(result, roll.moduleId).moduleType).toBe('$cycle');
        expect(roll.pattern!.period).toBe(4);
        expect(roll.pattern!.groove).toBeNull();
        expect(roll.pattern!.chords.map((c) => c.name)).toEqual([
            'c3:M7',
            'a2:m7',
            'd3:m9',
            'g2:7^1',
        ]);
        expect(
            result.patch.modules.some((m) => m.moduleType === '_pianoroll'),
        ).toBe(false);
    });

    test('is anchored at the call', () => {
        const source = 'const seq = $`c3 e3`\nlead: $saw(seq.pianoroll())';
        const [roll] = exec(source).pianorolls;
        const loc = roll.sourceLocation!;
        const line = source.split('\n')[loc.line - 1];
        const column =
            loc.line === 1 ? loc.column - FIRST_LINE_COLUMN_OFFSET : loc.column;
        expect(line.slice(column - 1)).toMatch(/^pianoroll\(\)/);
    });

    test('a signal records its notes through a _pianoroll', () => {
        const source = `const melody = $quantizer($sine('0.13hz').range('c3', 'c5'), 'C(major)')
lead: $sine(melody.pianoroll({ history: 4 }))`;
        const result = exec(source);
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('signal');
        expect(roll.history).toBe(4);
        expect(roll.pattern).toBeNull();
        const recorder = moduleOf(result, result.pianorolls[0].moduleId);
        expect(recorder.moduleType).toBe('_pianoroll');
        expect(recorder.params.gate).toBeUndefined();
        expect(recorder.params.history).toBe(4);
    });

    test("a sequencer's roll takes its own gate", () => {
        const source =
            "lead: $saw($`c3 e3`.playhead($ramp('1hz')).pianoroll())";
        const result = exec(source);
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('signal');
        const recorder = moduleOf(result, roll.moduleId);
        type Cable = { module: string; port: string };
        const pitch = [recorder.params.pitch].flat() as Cable[];
        const gate = [recorder.params.gate].flat() as Cable[];
        expect(gate).toHaveLength(pitch.length);
        for (const cable of gate) {
            expect(cable.port).toBe('gate');
            expect(cable.module).toBe(pitch[0].module);
        }
    });

    test('any module with a gate output lends it to its roll', () => {
        const result = exec('lead: $sine($midiCV().pianoroll())');
        const recorder = moduleOf(result, result.pianorolls[0].moduleId);
        expect(recorder.params.gate).toEqual([
            { lane: 0, module: '$midiCV-1', port: 'gate', type: 'cable' },
        ]);
    });

    test('traces the exact pitch when asked', () => {
        const traced = exec(
            "lead: $sine($sine('c3').pianoroll({ trace: true }))",
        );
        const plain = exec("lead: $sine($sine('c3').pianoroll())");
        const recorderOf = (result: DSLExecutionResult) =>
            moduleOf(result, result.pianorolls[0].moduleId);
        expect(traced.pianorolls[0].trace).toBe(true);
        expect(recorderOf(traced).params.trace).toBe(true);
        expect(recorderOf(plain).params.trace).toBeUndefined();
        expect(() =>
            exec("lead: $sine($sine('c3').pianoroll({ trace: 'yes' }))"),
        ).toThrow(/trace is true or false/);
    });

    test("a traced pattern's roll traces the past half of its window, gated", () => {
        const result = exec(
            'lead: $saw($`<c3 e3>`.pianoroll({ trace: true }))',
        );
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.history).toBe(2);
        const recorder = moduleOf(result, roll.moduleId);
        expect(recorder.moduleType).toBe('_pianoroll');
        expect(recorder.params.history).toBe(1);
        expect(recorder.params.notes).toBe(false);
        expect([recorder.params.gate].flat()).toEqual([
            expect.objectContaining({ port: 'gate' }),
        ]);
    });

    test('history overrides a pattern roll window width and its trace length', () => {
        const narrower = exec(
            'lead: $saw($`<c3 e3 g3 b3>`.pianoroll({ history: 2 }))',
        );
        expect(narrower.pianorolls[0].kind).toBe('pattern');
        expect(narrower.pianorolls[0].history).toBe(2);

        const wider = exec(
            'lead: $saw($`<c3 e3>`.pianoroll({ history: 6, trace: true }))',
        );
        const [roll] = wider.pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.history).toBe(6);
        expect(moduleOf(wider, roll.moduleId).params.history).toBe(3);

        const tiny = exec(
            'lead: $saw($`<c3 e3>`.pianoroll({ history: 1 / 64, trace: true }))',
        );
        expect(tiny.pianorolls[0].history).toBe(1 / 64);
        expect(moduleOf(tiny, tiny.pianorolls[0].moduleId).params.history).toBe(
            1 / 64,
        );

        const longDefault = exec('lead: $saw($`c3*4?`.pianoroll())');
        expect(longDefault.pianorolls[0].kind).toBe('pattern');
        expect(longDefault.pianorolls[0].history).toBe(8);

        const longCustom = exec(
            'lead: $saw($`c3*4?`.pianoroll({ history: 4 }))',
        );
        expect(longCustom.pianorolls[0].kind).toBe('pattern');
        expect(longCustom.pianorolls[0].history).toBe(4);
    });

    test("each voice takes its own module's gate", () => {
        const source = `const a = $cycle($\`c3 c3\`, { playhead: $ramp('1hz') })
const b = $cycle($\`e3 e3\`, { playhead: $ramp('1hz') })
lead: $sine($c(a, b).pianoroll())`;
        const result = exec(source);
        const recorder = moduleOf(result, result.pianorolls[0].moduleId);
        const gates = [recorder.params.gate].flat() as { module: string }[];
        expect(gates.map((g) => g.module)).toEqual(
            ([recorder.params.pitch].flat() as { module: string }[]).map(
                (p) => p.module,
            ),
        );
    });

    test('errors in a gate name the call and its line', () => {
        expect(() =>
            exec("\n\nlead: $saw($`c3`.pianoroll({ gate: 'nope' }))"),
        ).toThrow(/\.pianoroll: .*line 3/);
        expect(() =>
            exec("lead: $sine($sine('c3').pianoroll($sine('1hz')))"),
        ).toThrow(/options object, not a signal/);
    });

    test('reads no single output of a sequencer', () => {
        const source = 'lead: $saw($`c3 e3`.pianoroll())';
        const records = exec(source).outputResolutions;
        expect(records.filter((r) => r.slot === RECEIVER_SLOT)).toEqual([]);
    });

    test('a range pins the keys, in semitones from c4', () => {
        const source =
            "lead: $sine($`c3 e3`.pianoroll({ range: ['c3', 'c5'] }))";
        expect(exec(source).pianorolls[0].range).toEqual([-12, 12]);
    });

    test('a pattern roll moves with the global groove', () => {
        const [roll] = exec(
            'lead: $saw($`c3 e3`.pianoroll())\n$setGroove($swing(0.6))',
        ).pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.pattern!.groove?.timing[1]).toBeCloseTo(0.2, 12);
    });

    test("a pattern roll moves with the sequencer's own $groove", () => {
        const source = `const g = $groove({ timing: [0, 0.3], grid: 8 })
lead: $saw($cycle($\`c3 e3\`, { groove: g }).pianoroll())`;
        const [roll] = exec(source).pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.pattern!.groove).toEqual({ grid: 8, timing: [0, 0.3] });
    });

    test('a groove of 0 opts a pattern roll out of the global groove', () => {
        const source = `$setGroove($swing(0.6))
lead: $saw($cycle($\`c3 e3\`, { groove: 0 }).pianoroll())`;
        const [roll] = exec(source).pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.pattern!.groove).toBeNull();
    });

    test('a groove that cannot be known ahead draws what plays', () => {
        const source =
            "lead: $saw($cycle($`c3 e3`, { groove: $sine('1hz').range(0, 0.01) }).pianoroll())";
        expect(exec(source).pianorolls[0].kind).toBe('signal');
    });

    test('some voices of a pattern draw what they play', () => {
        const chord = '$`<c3:M7 a2:m7>`';
        expect(
            exec(`lead: $saw(${chord}[1].pianoroll())`).pianorolls[0].kind,
        ).toBe('signal');
        expect(
            exec(`lead: $saw($cycle(${chord}, { lanes: 2 }).pianoroll())`)
                .pianorolls[0].kind,
        ).toBe('signal');
    });

    test('a signal roll shows at most 16 voices', () => {
        const source =
            'lead: $sine($sine(Array.from({ length: 20 }, (_, i) => i / 12)).pianoroll())';
        expect(exec(source).pianorolls[0].lanes).toBe(16);
    });

    test('a traced pattern roll caps its recorder at 16 voices', () => {
        const stack = Array.from(
            { length: 18 },
            (_, i) => `c${(i % 4) + 2}`,
        ).join(',');
        const result = exec(
            `lead: $saw($\`${stack}\`.pianoroll({ trace: true }))`,
        );
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.lanes).toBe(16);
        const recorder = moduleOf(result, roll.moduleId);
        expect([recorder.params.pitch].flat()).toHaveLength(16);
        expect([recorder.params.gate].flat()).toHaveLength(16);
    });

    test('a tiny ribbon falls back to recording what plays even with omitted or minimum history', () => {
        const wide = exec(
            'lead: $saw($`c3`.ribbon(0, 0.001).pianoroll({ history: 8 }))',
        );
        expect(wide.pianorolls[0].kind).toBe('signal');
        expect(wide.pianorolls[0].history).toBe(8);

        const omitted = exec('lead: $saw($`c3`.ribbon(0, 0.0001).pianoroll())');
        expect(omitted.pianorolls[0].kind).toBe('signal');
        expect(omitted.pianorolls[0].history).toBe(8);

        const minHistory = exec(
            'lead: $saw($`c3`.ribbon(0, 0.0001).pianoroll({ history: 1 / 64 }))',
        );
        expect(minHistory.pianorolls[0].kind).toBe('signal');
        expect(minHistory.pianorolls[0].history).toBe(1 / 64);
    });

    test('mutating a reused options object does not retroactively change earlier rolls', () => {
        const source = `const opts: Record<string, unknown> = { color: 'rainbow' }
a: $saw($\`c3 e3\`.pianoroll(opts))
opts.gate = $\`c3 ~\`
b: $saw($\`g3 b3\`.pianoroll(opts))`;
        const { pianorolls } = exec(source);
        expect(pianorolls[0].kind).toBe('pattern');
        expect(pianorolls[1].kind).toBe('signal');
    });

    test('rejects options it does not take', () => {
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ colour: 'red' }))"),
        ).toThrow(/has no `colour` option/);
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ range: ['c5', 'c3'] }))"),
        ).toThrow(/lowest first/);
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ range: ['220hz', '880hz'] }))"),
        ).toThrow(/notes like 'c3' or V\/Oct volts/);
        expect(() =>
            exec('lead: $sine($`c3`.pianoroll({ range: [-1000, 1000] }))'),
        ).toThrow(/semitones from c4/);
        expect(() =>
            exec(
                "lead: $saw($sine(['c3', 'e3']).pianoroll({ gate: $g1([$`c3 ~`, $`~ e3`]) }))",
            ),
        ).toThrow(/signal group/);
        expect(() =>
            exec('lead: $sine($`c3`.pianoroll({ history: 0 }))'),
        ).toThrow(/history/);
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ color: 'blue' }))"),
        ).toThrow(/'single' or 'rainbow'/);
        expect(() =>
            exec('lead: $sine($`c3`.pianoroll({ history: 0.001 }))'),
        ).toThrow(/at least 1\/64/);
        expect(() => exec("lead: $sine($`c3`.pianoroll('wide'))")).toThrow(
            /options object/,
        );
        expect(() =>
            exec('lead: $sine($`c3`.pianoroll({ gate: { on: true } }))'),
        ).toThrow(/gate is a signal.*line 1/s);
    });
});
