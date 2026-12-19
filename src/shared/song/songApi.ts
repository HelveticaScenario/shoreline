/**
 * The song script API: the declarations a song script is checked against
 * (`song.d.ts`, built by `songDeclarations`) and their docs, which the Docs
 * panel's Song scripts page shows.
 */
import {
    functionName,
    type DocContent,
    type FunctionDoc,
} from '../dsl/referenceDocs';

/** A type the song API names, declared and documented. */
export interface SongTypeDoc {
    name: string;
    /** Its TypeScript declaration, as `song.d.ts` writes it. */
    declaration: string;
    /** One or two sentences of inline markdown. */
    description: string;
}

const songDocs = (
    summary: string,
    description: string,
    examples: DocContent['examples'],
): DocContent => ({
    categories: ['song'],
    description,
    examples,
    sections: [],
    summary,
});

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
            'Jump to a scene',
            'Plays a scene from the next bar or beat after the cues before it, where `bar()` stands, and ends the arrangement there: the scene plays on until you press Stop or Reload.',
            [
                {
                    code: `export async function arrange() {
    await cue('build', { bars: 4 });
    queue('drop', { on: 'nextBar' });
}`,
                    title: 'Hold the drop',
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
            'loopUntil(until: () => boolean, body: () => Promise<void>): Promise<void>',
        ],
        docs: songDocs(
            'Repeat a part',
            'Plays `body` again and again until `until` returns true, asking before each pass. Every pass must cue something.',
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
            ],
        ),
        params: {
            body: 'Cues one pass',
            until: 'Says when to stop',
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
            "interface QueueOptions {\n    on: 'nextBar' | 'nextBeat';\n}",
        description:
            "`on`: when the jump plays, `'nextBar'` or `'nextBeat'` of the song.",
        name: 'QueueOptions',
    },
];

/** Every name the song API documents, as the Docs panel lists them. */
export const SONG_NAMES: readonly string[] = [
    functionName(SONG_ARRANGE),
    ...SONG_API.map(functionName),
    ...SONG_TYPES.map(({ name }) => name),
];

/** A song API name's declaration and description, or null for another name. */
export function songDocsText(name: string): string | null {
    const fn = [SONG_ARRANGE, ...SONG_API].find(
        (f) => functionName(f) === name,
    );
    if (fn) {
        return `${fn.declarations.join('\n')}\n\n${fn.docs.description}`;
    }
    const type = SONG_TYPES.find((t) => t.name === name);
    return type ? `${type.declaration}\n\n${type.description}` : null;
}
