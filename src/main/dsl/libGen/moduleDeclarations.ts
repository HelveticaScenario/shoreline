import type { Schema, Schemas } from '../../../shared/dsl/schemaTypeResolver';
import { enoscScalePresets } from '../../../shared/dsl/enoscScales';
import {
    CLOCK_GLOBAL,
    CLOCK_MODULE,
    multiOutputInterfaceName,
    qualifiedMultiOutputInterfaceName,
} from '../../../shared/dsl/libTypeNames';
import { chooseOutput } from '../../../shared/dsl/outputResolutionRule';
import { formatOutputMeta, withMeta } from '../../../shared/dsl/paramRange';
import { jsDocComment } from '../jsDoc';
import { ModuleTree } from '../moduleTree';
import { outputName } from '../outputNames';
import { declared, documented, extending, page, type LibText } from './libText';
import {
    buildSignature,
    declaredRangeArgs,
    getFactoryReturnType,
    getOutputType,
    rangedArgs,
    rangedParams,
} from './moduleSignatures';

/**
 * Generate interface definition for multi-output modules.
 * The interface extends the type of the output a `cv` input takes, and has
 * every output by name behind an underscore.
 */
export function generateMultiOutputInterface(
    moduleSchema: Schema,
    indent: string,
): LibText[] {
    const outputs = moduleSchema.outputs || [];
    if (outputs.length <= 1) {
        return [];
    }

    const defaultOutput = outputs.find((o) => o.default) || outputs[0];
    // Read as a signal itself, the module is the output a `cv` input takes.
    const cvOutput = chooseOutput(outputs, 'cv');
    const baseType = getOutputType(outputs.find((o) => o.name === cvOutput)!);

    const interfaceName = multiOutputInterfaceName(moduleSchema);
    return [
        extending(
            baseType,
            documented(
                qualifiedMultiOutputInterfaceName(moduleSchema),
                page(
                    'module',
                    moduleSchema.name === CLOCK_MODULE
                        ? CLOCK_GLOBAL
                        : moduleSchema.name,
                ),
                ...jsDocComment(
                    [
                        `Output type for ${moduleSchema.name} module.`,
                        'Used directly, it stands for the output that fits the input it',
                        `is plugged into (\`_${outputName(defaultOutput.name)}\` unless another fits better); an output named`,
                        'itself is always that output.',
                    ],
                    indent,
                ),
                `${indent}export interface ${interfaceName} extends ${baseType} {`,
                `${indent}  /** This module's outputs, each followed by the lanes of \`other\`. */`,
                `${indent}  concat(other: ${baseType}): this;`,
                ...outputs.flatMap((output) => {
                    const doc = withMeta(
                        output.description,
                        formatOutputMeta(output),
                    );
                    return [
                        ...(doc ? [`${indent}  /** ${doc} */`] : []),
                        `${indent}  readonly _${outputName(output.name)}: ${getOutputType(output)};`,
                    ];
                }),
                `${indent}}`,
            ),
        ),
    ];
}

function renderFactoryFunction(
    moduleSchema: Schema,
    indent: string,
    allowId = true,
): LibText[] {
    const functionName = moduleSchema.name.split('.').pop()!;
    const { args, docLines } = buildSignature(moduleSchema, {
        allowId,
        positionalStart: 0,
    });
    const returnType = getFactoryReturnType(moduleSchema);

    const doc = jsDocComment(docLines, indent);
    const overload = (
        overloadArgs: string[],
        type: string,
        typeParams = '',
        overloadDoc = doc,
    ) => [
        ...overloadDoc,
        `${indent}export function ${functionName}${typeParams}(${overloadArgs.join(', ')}): ${type};`,
    ];
    const extra: LibText[] = [];
    const lines: string[] = [];
    const tagged = rangedParams(moduleSchema);
    if (tagged) {
        const receiver = moduleSchema.positionalArgs[0].name;
        lines.push(
            ...overload(
                rangedArgs(moduleSchema, args, tagged, receiver),
                'CollectionWithRange',
            ),
        );
    }
    const declaring = declaredRangeArgs(moduleSchema, args);
    if (declaring) {
        lines.push(...overload(declaring, 'CollectionWithRange'));
    }
    // A kit's `$cycle` reads each symbol's lane by name and fixes its lane count from its symbols.
    if (moduleSchema.name === '$cycle') {
        const configMatch = args[1]?.match(/^config(\??):\s*(.+)$/);
        if (configMatch) {
            const [, optional, configBody] = configMatch;
            extra.push(
                documented(
                    'CycleConfig',
                    page('module', '$cycle'),
                    `${indent}/** Configuration options for \`$cycle\`. */`,
                    `${indent}export type CycleConfig = ${configBody};`,
                ),
                '',
                documented(
                    'KitCycleConfig',
                    page('module', '$cycle'),
                    `${indent}/** Configuration options for \`$cycle\` on a kit pattern (without \`lanes\`). */`,
                    `${indent}export type KitCycleConfig = Omit<CycleConfig, 'lanes'>;`,
                ),
                '',
            );
            args[1] = `config${optional}: CycleConfig`;
            lines.push(
                ...overload(
                    [
                        'pattern: KitPattern<K>',
                        `config${optional}: KitCycleConfig`,
                        ...args.slice(2),
                    ],
                    'KitOutputs<K>',
                    '<K extends string>',
                    doc.filter((line) => !line.includes('- lanes -')),
                ),
            );
        } else {
            lines.push(
                ...overload(
                    ['pattern: KitPattern<K>', ...args.slice(1)],
                    'KitOutputs<K>',
                    '<K extends string>',
                ),
            );
        }
    }
    lines.push(...overload(args, returnType));

    return [
        ...extra,
        documented(
            moduleSchema.name,
            page('module', moduleSchema.name),
            ...lines,
        ),
    ];
}

function renderInterface(
    classSpec: Schema,
    indent: string,
    allowId = true,
): LibText[] {
    const lines: LibText[] = [];

    // Generate multi-output interface if needed
    const multiOutputInterface = generateMultiOutputInterface(
        classSpec,
        indent,
    );
    if (multiOutputInterface.length > 0) {
        lines.push(...multiOutputInterface);
        lines.push('');
    }

    // Render the factory function
    lines.push(...renderFactoryFunction(classSpec, indent, allowId));
    return lines;
}

/** The declarations of `tree`, the namespace of `path`. */
export function renderTree(
    tree: ModuleTree<Schema>,
    path: readonly string[] = [],
    allowId = true,
): LibText[] {
    const indent = '  '.repeat(path.length);
    const lines: LibText[] = [];

    for (const [segment, entry] of tree) {
        if (!(entry instanceof ModuleTree)) {
            lines.push(...renderInterface(entry, indent, allowId), '');
            continue;
        }
        const entryPath = [...path, segment];
        const name = entryPath.join('.');
        lines.push(
            documented(
                name,
                page('namespace', name),
                `${indent}export namespace ${segment} {`,
                ...renderTree(entry, entryPath, allowId),
                `${indent}}`,
            ),
            '',
        );
    }

    // Trim extra blank lines at this level.
    while (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines;
}

/**
 * `$enosc.scale.*`, merged into the `$enosc` module function: one constant
 * per preset in the engine's `EnoscScale` schema, plus `custom`. The executor
 * builds the values.
 */
export function renderEnoscNamespace(schemas: Schemas): LibText {
    const presets = enoscScalePresets(schemas).flatMap(
        ({ name, description }) => [
            `    /** ${description} */`,
            `    readonly ${name}: EnoscScale;`,
        ],
    );
    return documented(
        '$enosc',
        page('module', '$enosc'),
        'export namespace $enosc {',
        declared(
            '$enosc.scale',
            '  /**',
            "   * The 4ms Ensemble Oscillator's scales for `$enosc`'s `scale` param:",
            '   * its 12-TET and Octave banks as constants, and `custom`. A scale repeats',
            '   * at its last note, which is the octave unless noted.',
            '   *',
            '   * @example',
            "   * keys: $enosc('c3', $enosc.scale.harm4to7)",
            '   */',
            '  export const scale: {',
            ...presets,
            '    /**',
            "     * Your own scale, like the hardware's learn mode.",
            '     *',
            '     * @param notes Space-separated notes in semitones, in any order and',
            '     * fractional if you like (`"0 3 7 10"`); the lowest is the scale\'s first',
            '     * note. Up to 32 notes (31 when `repeatsOctave` is true), spanning at',
            '     * most 150 semitones.',
            '     * @param repeatsOctave `true` repeats the notes every octave (every',
            '     * two octaves if they span more than one, and so on). `false` makes the',
            '     * highest note the period the scale repeats at, so `"0 3 7"` repeats',
            '     * every fifth.',
            '     *',
            '     * @example',
            "     * keys: $enosc('c3', $enosc.scale.custom('0 2 3 7 9', true))",
            '     */',
            '    custom(notes: string, repeatsOctave: boolean): EnoscScale;',
            '  };',
        ),
        '}',
    );
}
