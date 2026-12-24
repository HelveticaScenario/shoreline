/** Patches that between them use every kind of node. */
export const PATCHES: readonly string[] = [
    `/**
 * @shoreline
 * @version 0.11.2
 */

$setTempo(120)
let notes = $\`c3 eb3 g3 bb3\`
// notes = $\`c3 ~ g3 [bb3 c4]\`

const key = (octave = 4) => \`a\${octave}(minor)\`
const voice = (n, { phaseOffset }) => {
  let body = $saw(n, { phaseOffset })
  // a note of its own
  body = body.lpf('800hz', 2)
  return body.amp($perc(n, { decay: 0.3 }))
}

lead$bass: $super(notes.scale(key(2)), voice, { voices: 3 })
  // .chorus()
  .track({ gain: 4.5, sends: [[verb, 2], [echo, 1 + 2 * 3]] })
bass: $group((mix) => mix.comp({ sidechain: lead }))
verb: $bus((mix) => mix.plate())
echo: $bus().delay(0.6)
`,
    `hat: $tr808
  .hiHat(
    closed := $\`0*16\`._trig.sub(open._trig),
    {
      open,
      // cut: $slider('cut', 3.2, -5, 5),
      accent: $\`<0 [3|4]>*8\`,
    },
  )
  .comp({ sidechain: kick, threshold: -0.205 })

const open = $\`<- <0!7 [0 - - 0]>>*4\`
const KILL = false
kick: $tr909.kick($\`0*4\`).amp(KILL ? 0 : 5)

const def = $deferred(4)
def.set([hat[0], ...def, 1.5, -(2 - 3)])
$v.shape(0.4).scale($bars(3 / 32)).out()
`,
    `const ott = (dry, opts = {}) => {
  const squash = { threshold: 1, 'up ratio': 4, ...opts }
  const bands = $xover(dry, { lowMidFreq: '120hz' })
  return $mix([bands._low, bands._high].map((band) => $comp(band, squash)))
}
const freqs = $range(64).map((i, _) => (i + 1) % 2 == 0 ? i : i ** 2)
mix: $mix(
  [
    $pulse(freqs),
    // $saw(freqs),
    $noise('white')
      .amp(3)
      // .lpf(200)
    ,
  ],
  { mode: 'average' },
)
  .scope()
`,
    // Small enough that performers keep landing on the same code.
    `bass: $saw('c2').lpf(800, 2)
let n = 1 + 2
n = 3
// n = 4
`,
];
