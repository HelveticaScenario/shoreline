import type { DocContent } from '../dsl/referenceDocs';

/** A type the song API names, declared and documented. */
export interface SongTypeDoc {
    name: string;
    /** Its TypeScript declaration, as `song.d.ts` writes it. */
    declaration: string;
    /** One or two sentences of inline markdown. */
    description: string;
}

/** The docs of a song API function, in the song's Docs category. */
export const songDocs = (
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
