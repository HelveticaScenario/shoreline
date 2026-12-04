import { describe, expect, test } from 'vitest';
import { WORKED_EXAMPLE, bothModes } from './spanMapChecks';

describe('the text a patch is lowered to', () => {
    test('a patch with tracks, groups, sends and a shared name', () => {
        expect(bothModes(WORKED_EXAMPLE)).toMatchInlineSnapshot(`
          "
          --- check
          const KEY = (octave?: number) => \`a\${octave}(dorian)\`
          $setTempo(130)

          const __sl_t0 = __sl_track(0, $tr909.kick($\`0 0 0 <0!3 [0 0]>\`));
          let seq; void sc; const __sl_t1 = __sl_track(1, $saw((seq = __sl_bind($\`<0 4 9 2>\`.scale(KEY(1))))).amp($perc(seq)));
          const __sl_t2 = __sl_track(2, $group().comp({ sidechain: kick }).track({ gain: 4.7 }));
          const __sl_t3 = __sl_track(3, $bus().plate());
          const __sl_t4 = __sl_track(4, $sine(seq).track({ sends: [verb, 2] }));
          export {};
          declare const kick: __SlTap<__SlReturn<() => typeof __sl_t0>>;
          declare const bass: __SlTap<__SlReturn<() => typeof __sl_t1>>;
          declare const sc: __SlTap<__SlReturn<() => typeof __sl_t2>>;
          declare const verb: __SlTap<__SlReturn<() => typeof __sl_t3>>;
          declare const lead: __SlTap<__SlReturn<() => typeof __sl_t4>>;

          --- runtime
          const KEY = (octave?: number) => \`a\${octave}(dorian)\`
          $setTempo(130)

          const __sl_t0 = __sl_track(0, $tr909.kick($\`0 0 0 <0!3 [0 0]>\`));
          let seq; const __sl_t1 = __sl_track(1, $saw((seq = $\`<0 4 9 2>\`.scale(KEY(1)))).amp($perc(seq)));
          const __sl_t2 = __sl_track(2, $group().comp({ sidechain: kick }).track({ gain: 4.7 }));
          const __sl_t3 = __sl_track(3, $bus().plate());
          const __sl_t4 = __sl_track(4, $sine(seq).track({ sends: [verb, 2] }));
          "
        `);
    });

    test("a track's label", () => {
        expect(
            bothModes(
                [
                    'S_bass: $saw(1);',
                    '_lead$2: $sine(1)',
                    'S__drums$3m :',
                    '  $saw(2)',
                ].join('\n'),
            ),
        ).toMatchInlineSnapshot(`
          "
          --- check
          const __sl_t0 = __sl_track(0, $saw(1));
          const __sl_t1 = __sl_track(1, $sine(1));
          const __sl_t2 = __sl_track(2,
            $saw(2));
          export {};
          declare const bass: __SlTap<__SlReturn<() => typeof __sl_t0>>;
          declare const lead: __SlTap<__SlReturn<() => typeof __sl_t1>>;
          declare const drums: __SlTap<__SlReturn<() => typeof __sl_t2>>;

          --- runtime
          const __sl_t0 = __sl_track(0, $saw(1));
          const __sl_t1 = __sl_track(1, $sine(1));
          const __sl_t2 = __sl_track(2,
            $saw(2));
          "
        `);
    });

    test('a comment for the checker', () => {
        expect(
            bothModes(
                ['// @ts-nocheck', '// @ts-ignore', 'bass: $sine(q := 1)'].join(
                    '\n',
                ),
            ),
        ).toMatchInlineSnapshot(`
          "
          --- check
          // @ts-nocheck
          // @ts-ignore
          let q; const __sl_t0 = __sl_track(0, $sine((q = __sl_bind(1))));
          export {};
          declare const bass: __SlTap<__SlReturn<() => typeof __sl_t0>>;

          --- runtime
          // @ts-nocheck
          // @ts-ignore
          let q; const __sl_t0 = __sl_track(0, $sine((q = 1)));
          "
        `);
    });

    test('a call of a track in a cycle', () => {
        expect(
            bothModes(
                ['a: $saw(1).amp(b)', 'a.scope()', 'b: $saw(2)'].join('\n'),
            ),
        ).toMatchInlineSnapshot(`
          "
          --- check
          const __sl_t0 = __sl_track(0, $saw(1).amp(b));
          void a.scope()
          const __sl_t1 = __sl_track(1, $saw(2));
          export {};
          declare const a: __SlTap<__SlReturn<() => typeof __sl_t0>>;
          declare const b: __SlTap<__SlReturn<() => typeof __sl_t1>>;

          --- runtime
          const __sl_t0 = __sl_track(0, $saw(1).amp(b));
          a.scope()
          const __sl_t1 = __sl_track(1, $saw(2));
          "
        `);
    });

    test('a statement that is cut short', () => {
        expect(
            bothModes(
                [
                    'bass: $saw(seq := $`c e`).am(',
                    '',
                    '// hi',
                    'lead: $sine(seq).amp(bass)',
                ].join('\n'),
            ),
        ).toMatchInlineSnapshot(`
          "
          --- check
          let seq; const __sl_t0 = __sl_track(0, $saw(seq = $\`c e\`).am(

          // hi
          ));const __sl_t1 = __sl_track(1, $sine(seq).amp(bass));
          export {};
          declare const bass: __SlTap<__SlReturn<() => typeof __sl_t0>>;
          declare const lead: __SlTap<__SlReturn<() => typeof __sl_t1>>;

          --- runtime
          let seq; const __sl_t0 = __sl_track(0, $saw(seq = $\`c e\`).am(

          // hi
          ));const __sl_t1 = __sl_track(1, $sine(seq).amp(bass));
          "
        `);
    });

    test('text that is left open', () => {
        expect(bothModes(["bass: $noise('pi", 'lead: $saw(`a ${b'].join('\n')))
            .toMatchInlineSnapshot(`
          "
          --- check
          const __sl_t0 = __sl_track(0, $noise('pi
          ));const __sl_t1 = __sl_track(1, $saw(\`a \${b
          }\`));
          export {};
          declare const bass: __SlTap<__SlReturn<() => typeof __sl_t0>>;
          declare const lead: __SlTap<__SlReturn<() => typeof __sl_t1>>;

          --- runtime
          const __sl_t0 = __sl_track(0, $noise('pi
          ));const __sl_t1 = __sl_track(1, $saw(\`a \${b
          }\`));
          "
        `);
    });
});
