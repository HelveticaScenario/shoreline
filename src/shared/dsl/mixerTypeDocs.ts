/** Docs of the DSL's mixer types: tracks, buses, groups and sends. */
import type { CheckedTypeDocumentation } from './typeDocs';

export const MIXER_TYPE_NAMES = [
    'Track',
    'TrackTap',
    'BusSignal',
    'BusTap',
    'BusTrackOptions',
    'GroupSignal',
    'GroupTap',
    'Send',
] as const;

type MixerTypeName = (typeof MIXER_TYPE_NAMES)[number];

export const MIXER_TYPE_DOCS: Record<MixerTypeName, CheckedTypeDocumentation> =
    {
        BusSignal: {
            definition: 'class extends Collection: one stereo lane',
            description:
                'The signal of a send-return bus, from `$bus()`: the mix of everything sent to it. ' +
                'Chain methods keep it a bus signal, so `$bus().plate().wet(2)` is one too, and so is any output of a chained module. ' +
                "The track labelling it is the bus's track, whose name other tracks send to. A ranged chain gives a `RangedBusSignal`, the same with a known range.",
            examples: [
                'verb: $bus().plate()\nlead: $saw($`c3 e3 g3`).track({ sends: [verb] })',
            ],
            name: 'BusSignal',
            seeAlso: ['BusTap', 'BusTrackOptions', 'Send', 'Track labels'],
        },
        BusTap: {
            definition: 'class { active; level; panning }',
            description:
                "A bus track as its label's name reads: what other tracks' `sends` take. It has no audio of its own, since a bus's audio is processed on its own track by chaining onto its `$bus()`. " +
                "It carries the bus's mixer controls.",
            examples: [
                "echo: $bus().delay(0.3)\nlead: $saw('c3').track({ sends: [[echo, 2]] })",
            ],
            name: 'BusTap',
            seeAlso: ['BusSignal', 'Send'],
        },
        BusTrackOptions: {
            definition:
                '{ gain?: Poly<Signal>; pan?: Poly<Signal>; spread?: LaneSum<Signal> }',
            description:
                "Options of a bus's `.track()`: those of `TrackOptions` but `sends`, since a bus cannot send to another bus.",
            examples: ['verb: $bus().plate().track({ gain: 2 })'],
            name: 'BusTrackOptions',
            seeAlso: ['TrackOptions', 'BusSignal'],
        },
        GroupSignal: {
            definition: 'class extends Collection: one stereo lane',
            description:
                'The signal of a group, from `$group()`: the sum of the tracks that play into it. ' +
                "Chain methods keep it a group signal. The track labelling it is the group's track, whose name other tracks' labels end in. " +
                'A ranged chain gives a `RangedGroupSignal`, the same with a known range.',
            examples: [
                'kick$drums: $tr808.kick($`c ~ c ~`)\nhats$drums: $tr808.hiHat($`c*8`)\ndrums: $group().comp()',
            ],
            name: 'GroupSignal',
            seeAlso: ['GroupTap', 'Track labels'],
        },
        GroupTap: {
            definition: 'class extends TrackTap',
            description:
                "A group track's final signal as its label's name reads: a `TrackTap` whose name other tracks' labels end in to play into the group.",
            examples: [
                'kick$drums: $tr808.kick($`c ~ c ~`)\ndrums: $group()\nbass: $saw($`c2*8`).amp($motionFollower(drums).range(5, 0))',
            ],
            name: 'GroupTap',
            seeAlso: ['GroupSignal', 'TrackTap'],
        },
        Send: {
            definition: 'BusTap | [bus: BusTap, level: SendLevel]',
            description:
                "A send to a bus in a track's `sends`, named by the bus's track name: the name alone sends at full level, and `[name, level]` at a linear level (5 is full, 0 none). " +
                "The level is any signal but a track's name; wrap one to use it as a level: `[bus, $c(name)]`.",
            examples: [
                "verb: $bus().plate()\necho: $bus().delay(0.3)\nlead: $saw('c3').track({ sends: [verb, [echo, 2]] })",
            ],
            name: 'Send',
            seeAlso: ['BusTap', 'TrackOptions'],
        },
        Track: {
            definition: 'class { scope(config?: ScopeConfig): this }',
            description:
                'A signal or bus with how it mixes into the mixer, from `.track()`. A track is heard once it is labelled. Only `.scope()` chains on it.',
            examples: ["lead: $saw('c3').track({ pan: -2 })"],
            name: 'Track',
            seeAlso: ['TrackOptions', 'Track labels', 'TrackTap'],
        },
        TrackTap: {
            definition: 'class extends Collection { active; level; panning }',
            description:
                "A track's final signal, as its label's name reads and as `$trackTap()` returns it: the track's audio after its pan, gain and mute or solo, one lane, stereo for a stereo track. " +
                "It also carries the track's mixer controls.",
            examples: [
                "kick: $tr808.kick($`c ~ c ~`)\nbass: $saw('c2').amp($motionFollower(kick).range(5, 0))",
            ],
            name: 'TrackTap',
            seeAlso: ['Track labels', 'GroupTap', 'Collection'],
        },
    };
