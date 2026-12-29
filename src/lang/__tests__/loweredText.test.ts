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
          void sc; const __sl_t1 = __sl_track(1, (() => { let seq; return $saw((seq = __sl_bind($\`<0 4 9 2>\`.scale(KEY(1))))).amp($perc(seq)); })());
          const __sl_t2 = __sl_mixer(2, $group((mix) => mix.comp({ sidechain: kick })).track({ gain: 4.7 }));
          const __sl_t3 = __sl_mixer(3, $bus((mix) => mix.plate()));
          const __sl_t4 = __sl_track(4, $sine(seq).track({ sends: [verb, 2] }));
          export {};
          declare const kick: __SlTrackTap;
          declare const bass: __SlTrackTap;
          declare const sc: __SlGroupTap;
          declare const verb: __SlBusTap;
          declare const lead: __SlTrackTap;

          --- runtime
          const KEY = __sl_in("KEY", () => ((octave?: number) => \`a\${octave}(dorian)\`));
          __sl_in("$setTempo", () => ($setTempo(130)));
          const __sl_t0 = __sl_track(0, __sl_in("kick", () => ($tr909.kick($\`0 0 0 <0!3 [0 0]>\`))));
          const __sl_t1 = __sl_track(1, __sl_in("bass", () => ((() => { let seq; return $saw((seq = $\`<0 4 9 2>\`.scale(KEY(1)))).amp($perc(seq)); })())));
          const __sl_t2 = __sl_mixer(2, __sl_in("sc", () => ($group((mix) => mix.comp({ sidechain: kick })).track({ gain: 4.7 }))));
          const __sl_t3 = __sl_mixer(3, __sl_in("verb", () => ($bus((mix) => mix.plate()))));
          const __sl_t4 = __sl_track(4, __sl_in("lead", () => ($sine(seq).track({ sends: [verb, 2] }))));
          "
        `);
    });

    test('a picture in a group', () => {
        expect(bothModes('dot$shapes: $v.shape(0.1)\nshapes$1: $v.group()'))
            .toMatchInlineSnapshot(`
          "
          --- check
          void shapes; const __sl_t0 = __sl_video(0, $v.shape(0.1));
          const __sl_t1 = __sl_video(1, $v.group());
          export {};
          declare const dot: __SlVideoTrackTap;
          declare const shapes: __SlVideoTrackTap;

          --- runtime
          const __sl_t0 = __sl_video(0, __sl_in("dot", () => ($v.shape(0.1))));
          const __sl_t1 = __sl_video(1, __sl_in("shapes", () => ($v.group())));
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
          declare const bass: __SlTrackTap;
          declare const lead: __SlTrackTap;
          declare const drums: __SlTrackTap;

          --- runtime
          const __sl_t0 = __sl_track(0, __sl_in("bass", () => ($saw(1))));
          const __sl_t1 = __sl_track(1, __sl_in("lead", () => ($sine(1))));
          const __sl_t2 = __sl_track(2, __sl_in("drums", () => ($saw(2))));
          "
        `);
    });

    test('a picture', () => {
        expect(bothModes('_back: $v.osc(10).hsv()\nlead: $saw(1)'))
            .toMatchInlineSnapshot(`
          "
          --- check
          const __sl_t0 = __sl_video(0, $v.osc(10).hsv());
          const __sl_t1 = __sl_track(1, $saw(1));
          export {};
          declare const back: __SlVideoTrackTap;
          declare const lead: __SlTrackTap;

          --- runtime
          const __sl_t0 = __sl_video(0, __sl_in("back", () => ($v.osc(10).hsv())));
          const __sl_t1 = __sl_track(1, __sl_in("lead", () => ($saw(1))));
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
          const __sl_t0 = __sl_track(0, (() => { let q; return $sine((q = __sl_bind(1))); })());
          export {};
          declare const bass: __SlTrackTap;

          --- runtime
          const __sl_t0 = __sl_track(0, __sl_in("bass", () => ((() => { let q; return $sine((q = 1)); })())));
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
          const __sl_t0 = __sl_track(0, $saw(seq = $\`c e\`).am(

          // hi
          ));const __sl_t1 = __sl_track(1, $sine(seq).amp(bass));
          export {};
          declare const bass: __SlTrackTap;
          declare const lead: __SlTrackTap;

          --- runtime
          const __sl_t0 = __sl_track(0, __sl_in("lead", () => ($sine(seq).amp(bass))));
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
              declare const bass: __SlTrackTap;
              declare const lead: __SlTrackTap;

              --- runtime

              "
            `);
    });
});
