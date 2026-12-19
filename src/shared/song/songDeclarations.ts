import { functionName, readDocText } from '../dsl/referenceDocs';
import { SONG_API, SONG_TYPES } from './songApi';

/** A declaration in `song.d.ts`, comment included, by the name it declares. */
export interface SongDeclaration {
    name: string;
    start: number;
    end: number;
}

export interface SongDeclarations {
    /** The text of `song.d.ts`. */
    text: string;
    declarations: SongDeclaration[];
}

const jsDoc = (lines: string[]): string =>
    `/**\n${lines.map((line) => ` * ${line}`.trimEnd()).join('\n')}\n */\n`;

/** The `song.d.ts` that song scripts are checked against, from the docs of `SONG_API`. */
export function songDeclarations(): SongDeclarations {
    let text = '';
    const declarations: SongDeclaration[] = [];
    const add = (name: string, declaration: string) => {
        const start = text.length;
        text += `${declaration}\n\n`;
        declarations.push({ end: text.length - 2, name, start });
    };
    for (const type of SONG_TYPES) {
        add(type.name, jsDoc([type.description]) + type.declaration);
    }
    for (const fn of SONG_API) {
        const order = (name: string) => fn.declarations[0].indexOf(`${name}:`);
        const params = Object.entries(fn.params)
            .sort(([a], [b]) => order(a) - order(b))
            .map(
                ([name, doc]) =>
                    `@param ${name} ${readDocText(doc).description}`,
            );
        const returns = fn.returns
            ? [`@returns ${fn.returns.description}`]
            : [];
        const doc = jsDoc([fn.docs.description, ...params, ...returns]);
        const overloads = fn.declarations.map((d) => `declare function ${d};`);
        add(functionName(fn), doc + overloads.join('\n'));
    }
    return { declarations, text };
}

/** The name declared at `offset` of `song.d.ts`, or null between declarations. */
export function songDeclarationAt(
    { declarations }: SongDeclarations,
    offset: number,
): string | null {
    return (
        declarations.find(({ end, start }) => start <= offset && offset < end)
            ?.name ?? null
    );
}
