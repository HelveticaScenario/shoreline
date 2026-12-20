/**
 * The song script API: the declarations a song script is checked against
 * (`song.d.ts`, built by `songDeclarations`) and their docs, which the Docs
 * panel's Song scripts page shows.
 */
import { functionName, type FunctionDoc } from '../dsl/referenceDocs';
import { songDocs, type SongTypeDoc } from './songDocShape';
import { MIDI_NAMESPACE, SONG_MIDI_API, SONG_MIDI_TYPES } from './songMidiApi';

/** The function every song script exports, which the song plays. */
export const SONG_ARRANGE: FunctionDoc = {
    declarations: ['arrange(): Promise<void>'],
    docs: songDocs(
        'The song, cue by cue',
        'Every song script exports it. Playing the song calls it, and each `await cue(...)` in it plays one part of the song after the last. When it returns, the last cue plays on until you press Stop.',
        [
            {
                code: `export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue('drop', { bars: 16 });
}`,
                title: 'Intro, then drop',
            },
        ],
    ),
    params: {},
    returns: { description: 'Resolves when the song has cued its last part' },
};

/** The functions a song script calls, each declared in `song.d.ts`. */
export const SONG_API: FunctionDoc[] = [
    {
        declarations: ['scope(...slots: string[]): void'],
        docs: songDocs(
            'The tracks the song plays',
            'Names the tracks and settings the song owns, as History shows them (`bass`, `$setTempo`). Call it once, at the top of the script. Without it the song owns every track its cues change; everything else stays yours to edit and update while it plays.',
            [
                {
                    code: `scope('bass', 'drums');

export async function arrange() {
    await cue('verse', { bars: 8 });
}`,
                    title: 'Only bass and drums',
                },
            ],
        ),
        params: { slots: 'Track or setting names' },
    },
    {
        declarations: ['cue(ref: CueRef, options: CueOptions): Promise<void>'],
        docs: songDocs(
            'Play a scene for some bars',
            "Plays a scene, a moment of History, or a scene per track in the song's tracks from the bar the last cue ends on. Await it before the next cue: it resolves two bars before its end, so the next part is ready on time.",
            [
                {
                    code: `export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue({ bass: 'drop', drums: 'intro' }, { bars: 8 });
}`,
                    title: 'A whole scene, then one per track',
                },
            ],
        ),
        params: {
            options: 'How long it plays',
            ref: 'A scene name, a History node id, or a scene per track',
        },
        returns: { description: 'Resolves two bars before the cue ends' },
    },
    {
        declarations: ['queue(ref: CueRef, options: QueueOptions): void'],
        docs: songDocs(
            'Launch a scene, like a clip',
            "Plays a scene from the next bar or beat after the song's time, where `bar()` stands, or after the press in a MIDI handler, like launching a clip; a cue that starts on that bar yields to it. Without `bars` it plays until the arrangement's next cue, or once `arrange()` has returned until the next launch or Stop; with `bars` it plays that long, and then the arrangement comes back where it stands. A newer launch replaces an older one from its bar.",
            [
                {
                    code: `export async function arrange() {
    await cue('build', { bars: 4 });
    queue('drop', { on: 'nextBar' });
}`,
                    title: 'Hold the drop',
                },
                {
                    code: `export async function arrange() {
    await cue('verse', { bars: 8 });
    queue('break', { bars: 2, on: 'nextBar' });
    await cue('chorus', { bars: 8 });
}`,
                    title: 'A break over the first two bars of the chorus',
                },
            ],
        ),
        params: {
            options: 'When it plays',
            ref: 'A scene name, a History node id, or a scene per track',
        },
    },
    {
        declarations: [
            'loopUntil(until: (() => boolean) | MidiNote, body: () => Promise<void>): Promise<void>',
        ],
        docs: songDocs(
            'Repeat a part',
            'Plays `body` again and again until `until` returns true, or until the `midi.note(...)` it is given is pressed after the loop began, asking a bar before each pass would begin: the pass playing always finishes, and the cue after the loop lands on its bar. Every pass must cue something.',
            [
                {
                    code: `export async function arrange() {
    await loopUntil(
        () => bar() >= 32,
        async () => {
            await cue('verse', { bars: 8 });
        },
    );
    await cue('outro', { bars: 8 });
}`,
                    title: 'Verses until bar 32',
                },
                {
                    code: `export async function arrange() {
    await loopUntil(midi.note('c2'), async () => {
        await cue('verse', { bars: 8 });
    });
    await cue('chorus', { bars: 8 });
}`,
                    title: 'Verses until the pad',
                },
            ],
        ),
        params: {
            body: 'Cues one pass',
            until: 'Says when to stop: a function, or a note to press',
        },
        returns: { description: 'Resolves after the last pass' },
    },
    {
        declarations: ['bar(): number'],
        docs: songDocs(
            'Where the song is',
            'The bar the next cue starts on, counted from 0 at the bar the song started.',
            [
                {
                    code: `export async function arrange() {
    while (bar() < 64) {
        await cue('groove', { bars: 16 });
    }
}`,
                    title: 'Groove for 64 bars',
                },
            ],
        ),
        params: {},
        returns: { description: 'The song bar the next cue starts on' },
    },
];

/** The types the song API names, each declared in `song.d.ts`. */
export const SONG_TYPES: SongTypeDoc[] = [
    {
        declaration:
            'type CueRef = string | { readonly [slot: string]: string };',
        description:
            "What a cue plays: a scene name, a History node id, or a map from track names to them, `{ bass: 'drop', drums: 'intro' }`, which plays only those tracks.",
        name: 'CueRef',
    },
    {
        declaration: 'interface CueOptions {\n    bars: number;\n}',
        description:
            '`bars`: how many bars the cue plays, above 0, in whole beats: `0.75` is three beats in 4/4.',
        name: 'CueOptions',
    },
    {
        declaration:
            "interface QueueOptions {\n    on: 'nextBar' | 'nextBeat';\n    bars?: number;\n}",
        description:
            "`on`: when the scene starts, `'nextBar'` or `'nextBeat'` of the song, counted from the press in a MIDI handler. `bars`: how long it plays, in whole beats; without it, it plays until the arrangement's next cue.",
        name: 'QueueOptions',
    },
];

/**
 * The song API's functions in the Docs panel's sections; `namespace` is
 * the one a script calls them through, or null for globals.
 */
export const SONG_SECTIONS: readonly {
    title: string;
    namespace: string | null;
    fns: readonly FunctionDoc[];
}[] = [
    { fns: [SONG_ARRANGE], namespace: null, title: 'The song' },
    { fns: SONG_API, namespace: null, title: 'Functions' },
    { fns: SONG_MIDI_API, namespace: MIDI_NAMESPACE, title: 'MIDI' },
];

/** What a script calls the song API by: `prefix` is `midi.` for the `midi` functions. */
export interface NamedSongFunction {
    name: string;
    prefix: string;
    fn: FunctionDoc;
    namespace: string | null;
}

/** Every function of the song API with the name it is called by, `midi.note` for the `midi` ones. */
export const NAMED_FUNCTIONS: readonly NamedSongFunction[] =
    SONG_SECTIONS.flatMap(({ fns, namespace }) => {
        const prefix = namespace === null ? '' : `${namespace}.`;
        return fns.map((fn) => ({
            fn,
            name: prefix + functionName(fn),
            namespace,
            prefix,
        }));
    });

/** Every type the song API names, each declared in `song.d.ts`. */
export const ALL_SONG_TYPES: readonly SongTypeDoc[] = [
    ...SONG_TYPES,
    ...SONG_MIDI_TYPES,
];

/** Every name the song API documents, as the Docs panel lists them. */
export const SONG_NAMES: readonly string[] = [
    ...NAMED_FUNCTIONS.map(({ name }) => name),
    ...ALL_SONG_TYPES.map(({ name }) => name),
];

/** A song API name's declaration and description, or null for another name. */
export function songDocsText(name: string): string | null {
    const named = NAMED_FUNCTIONS.find((f) => f.name === name);
    if (named) {
        const { fn, prefix } = named;
        const declarations = fn.declarations.map((d) => prefix + d);
        return `${declarations.join('\n')}\n\n${fn.docs.description}`;
    }
    const type = ALL_SONG_TYPES.find((t) => t.name === name);
    return type ? `${type.declaration}\n\n${type.description}` : null;
}
