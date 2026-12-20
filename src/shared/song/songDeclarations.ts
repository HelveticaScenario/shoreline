import { readDocText, type FunctionDoc } from '../dsl/referenceDocs';
import { ALL_SONG_TYPES, NAMED_FUNCTIONS, SONG_ARRANGE } from './songApi';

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

const jsDoc = (lines: string[], indent = ''): string =>
    `${indent}/**\n${lines.map((line) => `${indent} * ${line}`.trimEnd()).join('\n')}\n${indent} */\n`;

/** The JSDoc of `fn`: its description, then each param in declaration order. */
function fnDoc(fn: FunctionDoc, indent = ''): string {
    const order = (name: string) =>
        fn.declarations[0].search(new RegExp(`\\b${name}\\??:`));
    const params = Object.entries(fn.params)
        .sort(([a], [b]) => order(a) - order(b))
        .map(([name, doc]) => `@param ${name} ${readDocText(doc).description}`);
    const returns = fn.returns ? [`@returns ${fn.returns.description}`] : [];
    return jsDoc([fn.docs.description, ...params, ...returns], indent);
}

/**
 * The `song.d.ts` that song scripts are checked against, from the docs of
 * the song API: every function but `arrange`, which the script declares.
 */
export function songDeclarations(): SongDeclarations {
    let text = '';
    const declarations: SongDeclaration[] = [];
    const add = (name: string, declaration: string) => {
        const start = text.length;
        text += `${declaration}\n\n`;
        declarations.push({ end: text.length - 2, name, start });
    };
    for (const type of ALL_SONG_TYPES) {
        add(type.name, jsDoc([type.description]) + type.declaration);
    }
    const declared = NAMED_FUNCTIONS.filter(({ fn }) => fn !== SONG_ARRANGE);
    for (const { fn, name } of declared.filter((f) => f.namespace === null)) {
        const overloads = fn.declarations.map((d) => `declare function ${d};`);
        add(name, fnDoc(fn) + overloads.join('\n'));
    }
    const namespaces = new Set(declared.map(({ namespace }) => namespace));
    for (const namespace of namespaces) {
        if (namespace === null) {
            continue;
        }
        text += `declare namespace ${namespace} {\n`;
        for (const { fn, name } of declared.filter(
            (f) => f.namespace === namespace,
        )) {
            const overloads = fn.declarations.map((d) => `    function ${d};`);
            add(name, fnDoc(fn, '    ') + overloads.join('\n'));
        }
        text = `${text.trimEnd()}\n}\n`;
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
