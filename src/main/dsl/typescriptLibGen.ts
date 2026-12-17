import type { ModuleSchema } from '@modular/core';
import type { PatchDialect } from '@shoreline/lang';
import type { DocsIndex } from '../../shared/dsl/docsIndex';
import { dslModules } from '../../shared/dsl/dslModuleDocs';
import { GLOBAL_ENTRIES, GLOBALS } from '../../shared/dsl/globalDocs';
import { CLOCK_GLOBAL, CLOCK_MODULE } from '../../shared/dsl/libTypeNames';
import { renderDocContentJsDoc } from '../../shared/dsl/referenceDocs';
import type { Schemas } from '../../shared/dsl/schemaTypeResolver';
import { DSL_TYPE_NAMES } from '../../shared/dsl/typeDocs';
import { jsDocComment } from './jsDoc';
import { BUS_TYPES } from './libGen/busTypes';
import { chainDeclarations } from './libGen/chainDeclarations';
import { COLLECTION_TYPES } from './libGen/collectionTypes';
import { renderFunctions } from './libGen/functionDeclarations';
import { JAVASCRIPT_TYPES } from './libGen/javascriptTypes';
import {
    documented,
    page,
    libBlocks,
    libLines,
    printLib,
    type LibText,
} from './libGen/libText';
import {
    generateMultiOutputInterface,
    renderEnoscNamespace,
    renderTree,
} from './libGen/moduleDeclarations';
import { getFactoryReturnType } from './libGen/moduleSignatures';
import { patternTypeDeclarations } from './libGen/patternTypes';
import { TRACK_TYPES } from './libGen/trackTypes';
import { valueTypeDeclarations } from './libGen/valueTypes';
import { VIDEO_TYPES } from './libGen/videoTypes';
import { moduleTree } from './moduleTree';
import { generateVideoGlobals } from './videoLibGen';

/** What the lib declares whatever the modules are. */
function baseLibFor(dialect: PatchDialect): readonly LibText[] {
    return [
        ...JAVASCRIPT_TYPES,
        ...valueTypeDeclarations(dialect),
        ...patternTypeDeclarations(dialect),
        ...TRACK_TYPES,
        ...COLLECTION_TYPES,
        libLines(renderFunctions(GLOBALS, 'global')),
        ...generateVideoGlobals(),
        ...BUS_TYPES,
        ...VIDEO_TYPES,
    ];
}

function printDialectLib(schemas: Schemas, dialect: PatchDialect) {
    return printLib(
        libLines([
            '/* oxlint-disable */\ndeclare global {',
            libBlocks(baseLibFor(dialect)),
            '',
            ...generateDSL(schemas, dialect),
            '}\n\nexport {};\n',
        ]),
    );
}

/** The DSL's declarations, and where the Docs panel describes each. */
export function buildDeclarations(schemas: Schemas): {
    libSource: string;
    libSourceV2: string;
    docsIndex: DocsIndex;
} {
    const { entries, source } = printDialectLib(schemas, 'sl');
    const { entries: entriesV2, source: sourceV2 } = printDialectLib(
        schemas,
        'sl2',
    );
    const bySymbol: DocsIndex['bySymbol'] = {};
    for (const entry of entries) {
        bySymbol[entry.name] ??= entry.page;
    }
    for (const entry of entriesV2) {
        bySymbol[entry.name] ??= entry.page;
    }
    // A card's title need not be a declared name: `Poly<Signal>`.
    for (const name of DSL_TYPE_NAMES) {
        bySymbol[name] ??= { name, symbolType: 'type' };
    }
    return {
        docsIndex: { bySymbol, entries, entriesV2 },
        libSource: source,
        libSourceV2: sourceV2,
    };
}

/** The declarations of the modules and their chain methods, as lines. */
function generateDSL(
    schemas: Schemas,
    dialect: PatchDialect = 'sl',
): LibText[] {
    const sl2 = dialect === 'sl2';
    const allowId = !sl2;
    // Modules named with a leading `_` are internal, and $buffer has a custom
    // declaration below. In `.sl2`, `$cycle` is omitted as a function while
    // keeping its `CycleOutputs` interface for patterns.
    const userFacingSchemas = schemas.filter(
        (s) =>
            !s.name.startsWith('_') &&
            s.name !== '$buffer' &&
            (!sl2 || s.name !== '$cycle'),
    );
    const lines: LibText[] = renderTree(
        moduleTree(userFacingSchemas.map((s) => [s.name, s])),
        [],
        allowId,
    );

    if (sl2) {
        const cycleSchema = schemas.find((s) => s.name === '$cycle');
        if (cycleSchema) {
            lines.push('', ...generateMultiOutputInterface(cycleSchema, ''));
        }
    }

    // `$clock` is a ready-made `_clock`, whose outputs `userFacingSchemas`
    // leaves out.
    const clockSchema = schemas.find((s) => s.name === CLOCK_MODULE);
    if (clockSchema) {
        lines.push(
            '',
            ...generateMultiOutputInterface(clockSchema, ''),
            '',
            documented(
                CLOCK_GLOBAL,
                page('module', CLOCK_GLOBAL),
                '/** Global clock module running at 120 BPM by default. */',
                `export const ${CLOCK_GLOBAL}: ${getFactoryReturnType(clockSchema)};`,
            ),
        );
    }

    if (schemas.some((s) => s.name === '$enosc')) {
        lines.push('', renderEnoscNamespace(schemas));
    }

    // The live input is a `$signal`; its type is the one its docs show.
    if (schemas.some((s) => s.name === '$signal')) {
        lines.push('');
        for (const name of ['$input', '$inputMono']) {
            const entry = GLOBAL_ENTRIES.find((e) => e.name === name)!;
            lines.push(
                documented(
                    name,
                    page('global', name),
                    ...jsDocComment(
                        renderDocContentJsDoc(entry.docs, name),
                        '',
                    ),
                    `export const ${name}: ${entry.returns!.type};`,
                ),
            );
        }
    }

    const builtModules = dslModules(schemas as unknown as ModuleSchema[]);
    const bufferSig = sl2
        ? 'export function $buffer(input: Signal, lengthSeconds: number): BufferOutputRef;'
        : 'export function $buffer(input: Signal, lengthSeconds: number, config?: { id?: string }): BufferOutputRef;';
    lines.push(
        '',
        documented(
            '$buffer',
            page('module', '$buffer'),
            '/** Create a buffer module that captures an input signal into a circular audio buffer. */',
            bufferSig,
        ),
        '',
        ...renderFunctions(builtModules, 'module'),
        ...chainDeclarations(userFacingSchemas, builtModules, allowId),
    );
    return lines;
}
