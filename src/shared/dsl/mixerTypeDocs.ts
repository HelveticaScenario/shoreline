/** Docs of the DSL's audio mixer types: tracks, buses, groups and sends. */
import type { CheckedTypeDocumentation } from './typeDocs';

export const MIXER_TYPE_NAMES = [
    'Track',
    'TrackTap',
    'Bus',
    'BusTap',
    'BusTrackOptions',
    'Group',
    'GroupTap',
    'Send',
] as const;

type MixerTypeName = (typeof MIXER_TYPE_NAMES)[number];

export const MIXER_TYPE_DOCS: Record<MixerTypeName, CheckedTypeDocumentation> =
    {
        Bus: {
            definition: 'class { track(options?: BusTrackOptions) }',
            description:
                "A send-return bus, from `$bus()`: what other tracks send to by its track's name. " +
                'It is not a signal: its track plays the mix of everything sent to it, through the function given to `$bus`.',
            examples: [
                'verb: $bus((mix) => mix.plate())\nlead: $saw($`c3 e3 g3`).track({ gain: 4.5, sends: [verb] })',
            ],
            name: 'Bus',
            seeAlso: ['BusTap', 'BusTrackOptions', 'Send', 'Track labels'],
        },
        BusTap: {
            definition: 'class { active; level; panning }',
            description:
                "A bus track as its label's name reads: what other tracks' `sends` take. It has no audio of its own, since a bus's audio is processed on its own track, in the function given to its `$bus`. " +
                "It carries the bus's Audio Mixer controls.",
            examples: [
                "echo: $bus((mix) => mix.delay(0.3))\nlead: $saw('c3').track({ sends: [[echo, 2]] })",
            ],
            name: 'BusTap',
            seeAlso: ['Bus', 'Send'],
        },
        BusTrackOptions: {
            definition:
                '{ gain?: Poly<Signal>; pan?: Poly<Signal>; spread?: LaneSum<Signal> }',
            description:
                "Options of a bus's `.track()`: those of `TrackOptions` but `sends`, since a bus cannot send to another bus.",
            examples: ['verb: $bus((mix) => mix.plate()).track({ gain: 2 })'],
            name: 'BusTrackOptions',
            seeAlso: ['TrackOptions', 'Bus'],
        },
        Group: {
            definition: 'class { track(options?: TrackOptions) }',
            description:
                "A group, from `$group()`: the tracks whose labels end in its track's name play into it. " +
                'It is not a signal: its track plays their sum, through the function given to `$group`.',
            examples: [
                'kick$drums: $tr808.kick($`x ~ x ~`)\nhats$drums: $tr808.hiHat($`x*8`)\ndrums: $group((mix) => mix.comp())',
            ],
            name: 'Group',
            seeAlso: ['GroupTap', 'Track labels'],
        },
        GroupTap: {
            definition: 'class extends TrackTap',
            description:
                "A group track's final signal as its label's name reads: a `TrackTap` whose name other tracks' labels end in to play into the group.",
            examples: [
                'kick$drums: $tr808.kick($`x ~ x ~`)\ndrums: $group()\nbass: $saw($`c2*8`).amp($motionFollower(drums).range(5, 0))',
            ],
            name: 'GroupTap',
            seeAlso: ['Group', 'TrackTap'],
        },
        Send: {
            definition: 'BusTap | [bus: BusTap, level: SendLevel]',
            description:
                "A send to a bus in a track's `sends`, named by the bus's track name: the name alone sends at full level, and `[name, level]` at a linear level (5 is full, 0 none). " +
                "The level is any signal but a track's name; wrap one to use it as a level: `[bus, $c(name)]`.",
            examples: [
                "verb: $bus((mix) => mix.plate())\necho: $bus((mix) => mix.delay(0.3))\nlead: $saw('c3').track({ sends: [verb, [echo, 2]] })",
            ],
            name: 'Send',
            seeAlso: ['BusTap', 'TrackOptions'],
        },
        Track: {
            definition: 'class { scope(config?: ScopeConfig): this }',
            description:
                "A signal, bus or group with how its track plays into the mix, from `.track()`, which goes only on a track's whole value. Only `.scope()` chains on it.",
            examples: ["lead: $saw('c3').track({ pan: -2 })"],
            name: 'Track',
            seeAlso: ['TrackOptions', 'Track labels', 'TrackTap'],
        },
        TrackTap: {
            definition: 'class extends Collection { active; level; panning }',
            description:
                "A track's final signal, as its label's name reads and as `$trackTap()` returns it: the track's audio after its pan, gain and mute or solo, one lane, stereo for a stereo track. " +
                "It also carries the track's Audio Mixer controls.",
            examples: [
                "kick: $tr808.kick($`x ~ x ~`)\nbass: $saw('c2').amp($motionFollower(kick).range(5, 0))",
            ],
            name: 'TrackTap',
            seeAlso: ['Track labels', 'GroupTap', 'Collection'],
        },
    };
