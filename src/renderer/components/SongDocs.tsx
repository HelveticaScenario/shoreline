import React from 'react';
import {
    functionToReferenceEntry,
    type FunctionDoc,
    type ReferenceEntry,
} from '../../shared/dsl/referenceDocs';
import type { DslTypeName } from '../../shared/dsl/typeDocs';
import {
    ALL_SONG_TYPES,
    NAMED_FUNCTIONS,
    SONG_SECTIONS,
    type NamedSongFunction,
} from '../../shared/song/songApi';
import { InlineDoc, ReferenceCard } from './ReferenceCard';

/** The anchor of a song API name on the Song scripts page. */
export const songDocsId = (name: string) => `song-${name}`;

/** `fn`'s card entry, named as a script calls it: `midi.note` under `midi`. */
function entryOf({ fn, name, prefix }: NamedSongFunction): ReferenceEntry {
    const entry = functionToReferenceEntry(fn);
    return { ...entry, name, signature: prefix + entry.signature };
}

/** The song API's functions of `fns`, as a script calls them. */
const namedOf = (fns: readonly FunctionDoc[]) =>
    NAMED_FUNCTIONS.filter(({ fn }) => fns.includes(fn));

/** The Docs panel's Song scripts page: every name a song script can use. */
export const SongDocs: React.FC<{
    onTypeClick: (typeName: DslTypeName) => void;
}> = ({ onTypeClick }) => (
    <div>
        <h2>Song scripts</h2>
        <p className="types-intro">
            A song script, <code>name.song.ts</code> beside the patch{' '}
            <code>name.sl</code>, plays the patch's History scenes bar by bar
            while you keep playing everything else. Open it with the Song button
            of the History tab; the guide's Song scripts chapter walks through
            one.
        </p>
        {SONG_SECTIONS.map(({ fns, title }) => (
            <React.Fragment key={title}>
                <h3>{title}</h3>
                {namedOf(fns).map((named) => {
                    const entry = entryOf(named);
                    return (
                        <div key={entry.name} id={songDocsId(entry.name)}>
                            <ReferenceCard
                                entry={entry}
                                onTypeClick={onTypeClick}
                            />
                        </div>
                    );
                })}
            </React.Fragment>
        ))}
        <h3>Types</h3>
        {ALL_SONG_TYPES.map((type) => (
            <div
                key={type.name}
                id={songDocsId(type.name)}
                className="module-card"
            >
                <h4>
                    <code>{type.name}</code>
                </h4>
                <pre>{type.declaration}</pre>
                <p>
                    <InlineDoc text={type.description} />
                </p>
            </div>
        ))}
    </div>
);
