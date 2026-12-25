//! Running a drum's lanes in groups. Lanes form blocks of four from
//! the first. A block of three or four lanes runs as one [`X4`]
//! circuit, or as [`X2`] pairs, and a block of two as one pair, each where
//! the drum runs faster that way; every other lane runs alone at
//! [`Mono`] width.
//!
//! Each lane holds the [`Mono`] form of its own state. While its group
//! runs, the group holds the live form, and a patch update that changes
//! the lane count hands every group back to its lanes and gathers
//! the new groups from them.

use super::input::Input;
use super::simd::{Elementwise, Mask, Mono, Real, Simd, X2, X4, c};
use super::voice::{Circuit, Fire, Level, Voices, under};
use modular_dsp_common::PORT_MAX_LANES;

/// Lanes in a block, and in a full group.
pub const QUAD: usize = 4;

/// How a run of lanes is grouped.
#[derive(Clone, Copy)]
enum Width {
    One,
    Pair,
    Quad,
}

/// Hands `each` the groups `lanes` lanes of drum `D` run in, as each
/// one's first lane, number of lanes, and width.
#[inline(always)]
fn groups<D: Drum>(lanes: usize, mut each: impl FnMut(usize, usize, Width)) {
    #[cfg(any(test, feature = "test-hooks"))]
    if ALONE.get() {
        (0..lanes).for_each(|lane| each(lane, 1, Width::One));
        return;
    }
    for first in (0..lanes).step_by(QUAD) {
        let elements = (lanes - first).min(QUAD);
        if elements > 2 && D::RUNS_IN_QUADS {
            each(first, elements, Width::Quad);
        } else if elements > 1 && D::RUNS_IN_PAIRS {
            each(first, 2, Width::Pair);
            match elements {
                4 => each(first + 2, 2, Width::Pair),
                3 => each(first + 2, 1, Width::One),
                _ => {}
            }
        } else {
            for lane in first..first + elements {
                each(lane, 1, Width::One);
            }
        }
    }
}

#[cfg(any(test, feature = "test-hooks"))]
thread_local! {
    /// While set, every lane on this thread runs alone, so a test can
    /// compare each lane against its own grouped run.
    pub static ALONE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// A drum voice's circuit at every width.
pub trait Drum: 'static {
    /// Constants shared by every lane, fixed by the sample rate.
    type Shared;
    type Circuit<L: Simd>: Circuit<L, Shared = Self::Shared, Controls = Self::Controls<L>>
        + Elementwise<Element = Self::Circuit<Mono>>;
    /// Settings read once per sample.
    type Controls<L: Simd>: Default + Elementwise<Element = Self::Controls<Mono>>;
    /// State a group runs every sample for its lanes besides their
    /// circuits, such as the sources the settings come from. Each lane
    /// holds its own, in the [`Mono`] form, while it runs alone.
    type Sources<L: Simd>: Default;
    /// Whether three or four lanes run faster as one [`X4`] group than
    /// one at a time.
    const RUNS_IN_QUADS: bool;
    /// Whether two lanes run faster as one [`X2`] pair than one at a time.
    const RUNS_IN_PAIRS: bool;
}

/// A drum module's lanes, as the module reads them each sample.
pub trait LaneInputs<D: Drum> {
    /// One lane's state.
    type Lane;

    /// The lane's strike detector and circuits.
    fn voices(lane: &mut Self::Lane) -> &mut Voices<D::Circuit<Mono>>;
    /// Lane `lane`'s trigger and settings this sample, running alone.
    fn inputs(&self, lane_index: usize, lane: &mut Self::Lane) -> (f32, D::Controls<Mono>);

    /// The triggers and settings of a group of lanes, `members`, from
    /// `first` on, with the group's `sources`; by default each lane's
    /// [`Self::inputs`], element by element.
    #[inline]
    fn group_inputs<L: Simd>(
        &self,
        first: usize,
        members: &mut [Self::Lane],
        _sources: &mut D::Sources<L>,
        triggers: &mut [f32; QUAD],
    ) -> D::Controls<L> {
        let mut controls = D::Controls::<L>::default();
        for (element, lane) in members.iter_mut().enumerate() {
            let (trigger, element_controls) = self.inputs(first + element, lane);
            triggers[element] = trigger;
            controls.set_element(element, &element_controls);
        }
        controls
    }

    /// Reads a lane running alone after each of its samples.
    #[inline]
    fn stepped(_lane: &mut Self::Lane) {}

    /// Reads a group's sounding circuits, `voice`, after they step, with
    /// `sounding` marking the elements of `members` they sound for.
    #[inline]
    fn group_stepped<L: Simd>(_members: &mut [Self::Lane], _voice: &D::Circuit<L>, _sounding: u32) {
    }

    /// Moves `lane`'s sources into element `element` of a group's.
    #[inline]
    fn load_sources<L: Simd>(
        _lane: &mut Self::Lane,
        _element: usize,
        _sources: &mut D::Sources<L>,
    ) {
    }

    /// Moves element `element` of a group's sources back into `lane`.
    #[inline]
    fn unload_sources<L: Simd>(_lane: &mut Self::Lane, _element: usize, _sources: &D::Sources<L>) {}
}

/// The settings every lane of a drum runs with this sample.
pub struct Run<'a, D: Drum, I: Input> {
    pub accent: I,
    pub restart: bool,
    pub fade_samples: u32,
    pub shared: &'a D::Shared,
}

/// A drum's groups, by their first lane: a group of four from each
/// block's first, and a pair from each block's first and third.
pub struct Groups<D: Drum> {
    /// The lane count the groups are laid out for, counting sides, and
    /// the channels per lane.
    lanes: usize,
    channels: usize,
    quads: Box<[VoiceGroup<X4, D>]>,
    pairs: Box<[VoiceGroup<X2, D>]>,
}

impl<D: Drum> Default for Groups<D> {
    fn default() -> Self {
        Self {
            lanes: 0,
            channels: 1,
            quads: Box::default(),
            pairs: Box::default(),
        }
    }
}

impl<D: Drum> Groups<D>
where
    D::Circuit<Mono>: Fire,
{
    /// Groups for every lane count a module can have. Allocates, so it
    /// belongs in `init`.
    pub fn new() -> Self {
        let quads = if D::RUNS_IN_QUADS {
            PORT_MAX_LANES / QUAD
        } else {
            0
        };
        let pairs = if D::RUNS_IN_PAIRS {
            PORT_MAX_LANES / 2
        } else {
            0
        };
        Self {
            lanes: 0,
            channels: 1,
            quads: (0..quads).map(|_| VoiceGroup::default()).collect(),
            pairs: (0..pairs).map(|_| VoiceGroup::default()).collect(),
        }
    }

    /// Lays out `count` lanes at `channels` per lane, gathering each
    /// lane's state from where the last layout left it. When the channels
    /// change, each side's circuits move to where that side now sits, and
    /// a side a lane gains starts from its left side.
    pub fn layout<A: LaneInputs<D>>(&mut self, lanes: &mut [A::Lane], count: usize, channels: usize)
    where
        A::Lane: modular_dsp_common::SeedSide,
    {
        let (old, new) = (self.channels.max(1), channels.max(1));
        let moved = |side: usize| {
            let (lane, side) = (side / old, side % old);
            (side < new)
                .then_some(lane * new + side)
                .filter(|&k| k < count)
        };
        groups::<D>(self.lanes, |first, elements, width| match width {
            Width::One => {}
            Width::Pair => self.pairs[first / 2].unload_to::<A>(lanes, first, elements, moved),
            Width::Quad => self.quads[first / QUAD].unload_to::<A>(lanes, first, elements, moved),
        });
        if new > old {
            let old_lanes = self.lanes / old;
            for k in 0..count {
                let (lane, side) = (k / new, k % new);
                if side >= old && lane < old_lanes {
                    let (left, rest) = lanes.split_at_mut(k);
                    modular_dsp_common::SeedSide::seed_side(&mut rest[0], &left[k - side]);
                }
            }
        }
        self.channels = new;
        groups::<D>(count, |first, elements, width| {
            let members = &mut lanes[first..first + elements];
            match width {
                Width::One => {}
                Width::Pair => self.pairs[first / 2].load::<A>(members),
                Width::Quad => self.quads[first / QUAD].load::<A>(members),
            }
        });
        self.lanes = count;
    }

    /// Runs one sample of every lane, handing `out` each lane's
    /// output.
    #[inline]
    pub fn run<A: LaneInputs<D>, I: Input>(
        &mut self,
        adapter: &A,
        lanes: &mut [A::Lane],
        run: &Run<D, I>,
        mut out: impl FnMut(usize, f32),
    ) {
        groups::<D>(lanes.len(), |first, elements, width| {
            let members = &mut lanes[first..first + elements];
            match width {
                Width::One => {
                    let lane = &mut members[0];
                    let (trigger, controls) = adapter.inputs(first, lane);
                    let v = A::voices(lane).process(
                        trigger,
                        run.accent,
                        first,
                        run.restart,
                        run.fade_samples,
                        run.shared,
                        &controls,
                    );
                    A::stepped(lane);
                    out(first, v);
                }
                Width::Pair => self.pairs[first / 2].run(adapter, members, first, run, &mut out),
                Width::Quad => self.quads[first / QUAD].run(adapter, members, first, run, &mut out),
            }
        });
    }
}

/// A group's circuits at width `L`: the sounding circuits and the cut-off
/// ones fading out under them. A element whose circuit settles is parked: its
/// lane's [`Voices`] holds the circuit as it settled, as a lane
/// running alone would, while the element runs on unheard, and the lane's
/// next hit starts from the parked circuit.
struct VoiceGroup<L: Simd, D: Drum> {
    voice: D::Circuit<L>,
    tail: D::Circuit<L>,
    trim: Level<L>,
    tail_trim: L::S,
    parked: u32,
    sources: D::Sources<L>,
}

impl<L: Simd, D: Drum> Default for VoiceGroup<L, D> {
    fn default() -> Self {
        Self {
            voice: Default::default(),
            tail: Default::default(),
            trim: Default::default(),
            tail_trim: Default::default(),
            parked: u32::MAX,
            sources: Default::default(),
        }
    }
}

impl<L: Simd, D: Drum> VoiceGroup<L, D>
where
    D::Circuit<Mono>: Fire,
{
    /// Takes up the circuits of `members`, one lane per element. Elements past
    /// them rest.
    fn load<A: LaneInputs<D>>(&mut self, members: &mut [A::Lane]) {
        *self = Self::default();
        for (element, lane) in members.iter_mut().enumerate() {
            A::load_sources(lane, element, &mut self.sources);
            let v = A::voices(lane);
            self.voice.set_element(element, &v.voice);
            self.tail.set_element(element, &v.tail);
            self.trim.set_element(element, &v.trim);
            self.tail_trim.set_element(element, &v.tail_trim);
            if !v.voice.settled() {
                self.parked &= !(1 << element);
            }
        }
    }

    /// Hands the circuits of the group's `elements` elements, for lanes
    /// from `first` on, back to lane `to(first + element)` of `lanes`, if
    /// it has one.
    fn unload_to<A: LaneInputs<D>>(
        &self,
        lanes: &mut [A::Lane],
        first: usize,
        elements: usize,
        to: impl Fn(usize) -> Option<usize>,
    ) {
        for element in 0..elements {
            let Some(k) = to(first + element) else {
                continue;
            };
            let lane = &mut lanes[k];
            A::unload_sources(lane, element, &self.sources);
            let v = A::voices(lane);
            if self.parked & (1 << element) == 0 {
                v.voice = self.voice.element(element);
            }
            v.tail = self.tail.element(element);
            v.trim = self.trim.element(element);
            v.tail_trim = self.tail_trim.element(element);
        }
    }

    /// Runs one sample of each lane in `members`, from `first` on, as
    /// [`Voices::process`] does for one lane, handing `out` each
    /// lane's output.
    #[inline(never)]
    fn run<A: LaneInputs<D>, I: Input>(
        &mut self,
        adapter: &A,
        members: &mut [A::Lane],
        first: usize,
        run: &Run<D, I>,
        out: &mut impl FnMut(usize, f32),
    ) {
        let live = (1u32 << members.len()) - 1;
        let trim = <D::Circuit<Mono> as Fire>::accent_trim(run.shared) - 1.0;
        let mut triggers = [0.0; QUAD];
        let mut controls = adapter.group_inputs(first, members, &mut self.sources, &mut triggers);
        for (element, lane) in members.iter_mut().enumerate() {
            let v = A::voices(lane);
            let Some(accent) = v
                .strike
                .process(triggers[element], run.accent, first + element)
            else {
                continue;
            };
            let mut circuit = if self.parked & (1 << element) != 0 {
                v.voice
            } else {
                self.voice.element(element)
            };
            if run.restart && !circuit.settled() {
                self.tail.set_element(element, &circuit);
                self.tail_trim
                    .set_element(element, &self.trim.element(element).now());
                v.tail_left = run.fade_samples;
                circuit = Default::default();
            }
            if trim != 0.0 {
                let mut element_trim = self.trim.element(element);
                element_trim.set(trim * accent, !circuit.settled(), run.fade_samples);
                self.trim.set_element(element, &element_trim);
            }
            circuit.fire(accent, run.shared);
            self.voice.set_element(element, &circuit);
            self.parked &= !(1 << element);
        }
        // Elements past the group's lanes follow its first, so they run on
        // settings a lane could have.
        let first_controls = controls.element(0);
        for element in members.len()..L::WIDTH {
            controls.set_element(element, &first_controls);
        }

        let settled = self.voice.settled().bits() & live & !self.parked;
        if settled != 0 {
            for (element, lane) in members.iter_mut().enumerate() {
                if settled & (1 << element) != 0 {
                    A::voices(lane).voice = self.voice.element(element);
                }
            }
            self.parked |= settled;
        }

        let sounding = live & !self.parked;
        let mut y = c::<L::S>(0.0);
        if sounding != 0 {
            let step = self.voice.step(run.shared, &controls);
            y = L::S::select(L::mask(sounding), step, y);
        }
        A::group_stepped(members, &self.voice, sounding);
        if trim != 0.0 {
            y *= c::<L::S>(1.0) + self.trim.next();
        }
        let mut tails = 0;
        let mut fade = c::<L::S>(0.0);
        for (element, lane) in members.iter_mut().enumerate() {
            let v = A::voices(lane);
            if v.tail_left > 0 {
                tails |= 1 << element;
                fade.set_element(element, &(v.tail_left as f32 / run.fade_samples as f32));
                v.tail_left -= 1;
            }
        }
        if tails != 0 {
            let mut tail = fade * self.tail.step(run.shared, &controls);
            if trim != 0.0 {
                tail *= c::<L::S>(1.0) + self.tail_trim;
            }
            y = L::S::select(L::mask(tails), under(y, tail), y);
        }
        for element in 0..members.len() {
            out(first + element, y.element(element));
        }
    }
}

#[cfg(test)]
mod parking {
    //! A circuit that settles within a few samples, struck on a schedule,
    //! so its elements settle, park and strike again while others ring.

    use super::{ALONE, Drum, Groups, LaneInputs, Run};
    use crate::simd::{Mono, Real, Simd, c, elementwise};
    use crate::voice::{Circuit, Fire, Voices};

    #[derive(Clone, Copy, Default)]
    struct Ring<L: Simd = Mono> {
        level: L::S,
        phase: L::S,
    }

    elementwise!(Ring { level, phase });

    impl Fire for Ring {
        fn fire(&mut self, accent: f32, _: &()) {
            self.level += 1.0 + accent;
        }
    }

    impl<L: Simd> Circuit<L> for Ring<L> {
        type Shared = ();
        type Controls = L::S;

        fn settled(&self) -> L::SM {
            self.level.lt(c(0.05))
        }

        fn step(&mut self, _: &(), &rate: &L::S) -> L::S {
            self.phase = (self.phase + rate).fract();
            self.level *= 0.7;
            self.level * self.phase
        }
    }

    struct RingDrum<const RUNS_IN_QUADS: bool, const RUNS_IN_PAIRS: bool>;

    impl<const Q: bool, const P: bool> Drum for RingDrum<Q, P> {
        type Shared = ();
        type Circuit<L: Simd> = Ring<L>;
        type Controls<L: Simd> = L::S;
        type Sources<L: Simd> = ();
        const RUNS_IN_QUADS: bool = Q;
        const RUNS_IN_PAIRS: bool = P;
    }

    /// Strikes lane `lane` on samples where `strikes(sample, lane)`.
    struct Script {
        sample: usize,
    }

    fn strikes(sample: usize, lane: usize) -> bool {
        (sample + 3 * lane) % (7 + 5 * lane) < 2
    }

    impl<const Q: bool, const P: bool> LaneInputs<RingDrum<Q, P>> for Script {
        type Lane = Voices<Ring>;

        fn voices(lane: &mut Voices<Ring>) -> &mut Voices<Ring> {
            lane
        }

        fn inputs(&self, lane: usize, _: &mut Voices<Ring>) -> (f32, f32) {
            let trigger = if strikes(self.sample, lane) { 5.0 } else { 0.0 };
            (trigger, 0.11 + 0.07 * lane as f32)
        }
    }

    /// Every lane's output over `samples` samples, the lane count
    /// changing to each of `counts` in turn.
    fn run<const Q: bool, const P: bool>(
        restart: bool,
        counts: &[usize],
        samples: usize,
    ) -> Vec<Vec<f32>> {
        let accent: &[f32] = &[0.0; 6];
        let run = Run::<RingDrum<Q, P>, _> {
            accent,
            restart,
            fade_samples: 3,
            shared: &(),
        };
        let mut groups = Groups::<RingDrum<Q, P>>::new();
        let mut lanes = vec![Voices::<Ring>::default(); 6];
        let mut out = vec![Vec::new(); 6];
        let mut last = 0;
        for (segment, &count) in counts.iter().enumerate() {
            // As a patch update does, lanes past the last count start
            // afresh.
            lanes[last..].fill(Voices::default());
            groups.layout::<Script>(&mut lanes, count, 1);
            last = count;
            for sample in segment * samples..(segment + 1) * samples {
                let mut values = [0.0; 6];
                groups.run(&Script { sample }, &mut lanes[..count], &run, |lane, v| {
                    values[lane] = v;
                });
                for (lane, samples) in out.iter_mut().enumerate() {
                    samples.push(values[lane]);
                }
            }
        }
        out
    }

    fn check<const Q: bool, const P: bool>() {
        for restart in [false, true] {
            for counts in [&[6][..], &[4, 6, 3, 1, 5, 2, 6]] {
                let grouped = run::<Q, P>(restart, counts, 60);
                ALONE.set(true);
                let alone = run::<Q, P>(restart, counts, 60);
                ALONE.set(false);
                assert_eq!(
                    grouped, alone,
                    "quad {Q}, pair {P}, restart {restart}, {counts:?}"
                );
            }
        }
    }

    #[test]
    fn settled_elements_park_and_strike_again_as_alone() {
        check::<true, true>();
        check::<true, false>();
        check::<false, true>();
    }
}
