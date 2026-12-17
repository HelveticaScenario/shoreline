import { migrateSlToSl2 } from '@shoreline/lang';

/**
 * Handcrafted idiomatic `.sl2` rewrites for examples that use constructs
 * `.sl2` forbids or spells differently (`$cycle`, `.cycle()`, top-level
 * `for..of`, `$deferred` feedback, multi-statement `$v.buffer` ping-pong,
 * top-level destructuring).
 */
export const MANUAL_SL2_REWRITES: Readonly<Record<string, string>> = {
    '$cycle: Swung hats over a straight bass': [
        '$setGroove($swing(0.6))',
        'const hats = $`c5*8`',
        'const bass = $`c2*4`.groove(0)',
        "noise: $noise('white')",
        '  .amp($perc(hats, { decay: 0.05 }))',
        '  .amp(hats._velocity)',
        "melody: $saw(bass).lpf('c4', 1).amp($adsr(bass))",
    ].join('\n'),

    '$groove: Shuffled eighths with soft offbeats': [
        'const g = $groove({',
        '  timing: [0, 0.3],',
        '  velocity: [1, 0.6],',
        '  grid: 8,',
        '})',
        'const seq = $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(g).velocity(g._velocity)',
        'melody: $sine(seq).amp($adsr(seq)).amp(seq._velocity)',
    ].join('\n'),

    'Pattern.cycle': 'const seq = $`c e g`.ribbon(0, 2)',

    'Collection: 4': [
        'const chord = {',
        "  const c = $saw('c3:m7')",
        '  for (const voice of c) voice.scope() // one voice at a time',
        '  c',
        '}',
    ].join('\n'),

    'DeferredCollection: 1': [
        'lead: {',
        '  const fb = $deferred()',
        "  const echo = $noise('white').add(fb.amp(3)).delay(0.25)",
        '  fb.set(echo)',
        '  echo',
        '}',
    ].join('\n'),

    '$deferred: Noise feeding back through a delay': [
        'noise: {',
        '  const fb = $deferred()',
        "  const echoed = $delay($noise('white').amp(fb[0]), 0.25)",
        '  fb.set(echoed)',
        '  echoed',
        '}',
    ].join('\n'),

    "declarations: const [low, high] = $saw(['c3', 'e3', 'g3', 'b3']).chunk(2)":
        [
            "const chunks = $saw(['c3', 'e3', 'g3', 'b3']).chunk(2)",
            'sound: chunks[0].track({ pan: -5 })',
            'sound2: chunks[1].track({ pan: 5 })',
        ].join('\n'),

    "declarations: const voices = $c($sine('c3'), $sine('e3'), $sine('g3'))": [
        "const voices = $c($sine('c3'), $sine('e3'), $sine('g3'))",
        'keys: voices.amp(0.5)',
        'const scoped = {',
        '  for (const v of voices) v.scope()',
        '}',
        'const arr = [...voices]',
        'const first = voices[0]',
    ].join('\n'),

    'declarations: melody: $`c4 e4 g4`.cycle({ ribbon: [0, 2] }).saw()':
        'melody: $`c4 e4 g4`.ribbon(0, 2).saw()',
};

export function rewriteSlToSl2(source: string, title?: string): string {
    if (title && Object.hasOwn(MANUAL_SL2_REWRITES, title)) {
        return MANUAL_SL2_REWRITES[title];
    }
    return migrateSlToSl2(source);
}
