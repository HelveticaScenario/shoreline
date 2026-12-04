import type { Schema, Schemas } from '../../../shared/dsl/schemaTypeResolver';
import { enoscScalePresets } from '../../../shared/dsl/enoscScales';
import {
    CHAINED_SUFFIX,
    CLOCK_GLOBAL,
    CLOCK_MODULE,
    chainedOutputsTypeName,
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
    receiverType,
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
    // Chained from a bus or group, the module and each output keep the
    // receiver's own type.
    const chained = (type: string) => receiverType(type, 'Plain', 'Ranged');
    const chainedName = `${interfaceName}${CHAINED_SUFFIX}`;

    const ownPage = page(
        'module',
        moduleSchema.name === CLOCK_MODULE ? CLOCK_GLOBAL : moduleSchema.name,
    );
    const chainedPath = chainedOutputsTypeName(moduleSchema);
    return [
        extending(
            baseType,
            documented(
                chainedPath,
                ownPage,
                ...jsDocComment(
                    [
                        `The outputs of ${moduleSchema.name} chained from a signal of type \`Plain\`, or \`Ranged\` where one has a range.`,
                    ],
                    indent,
                ),
                `${indent}export type ${chainedName}<Plain, Ranged> = ${chained(baseType)} & {`,
                `${indent}  /** This module's outputs, each followed by the lanes of \`other\`. */`,
                `${indent}  concat(other: ${baseType}): ${chainedName}<Plain, Ranged>;`,
                ...outputs.flatMap((output) => {
                    const doc = withMeta(
                        output.description,
                        formatOutputMeta(output),
                    );
                    return [
                        ...(doc ? [`${indent}  /** ${doc} */`] : []),
                        `${indent}  readonly _${outputName(output.name)}: ${chained(getOutputType(output))};`,
                    ];
                }),
                `${indent}};`,
            ),
        ),
        extending(
            chainedPath,
            documented(
                qualifiedMultiOutputInterfaceName(moduleSchema),
                ownPage,
                ...jsDocComment(
                    [
                        `Output type for ${moduleSchema.name} module.`,
                        'Used directly, it stands for the output that fits the input it',
                        `is plugged into (\`_${outputName(defaultOutput.name)}\` unless another fits better); an output named`,
                        'itself is always that output.',
                    ],
                    indent,
                ),
                `${indent}export interface ${interfaceName} extends ${chainedName}<Collection, CollectionWithRange> {}`,
            ),
        ),
    ];
}

function renderFactoryFunction(moduleSchema: Schema, indent: string): LibText {
    const functionName = moduleSchema.name.split('.').pop()!;
    const { args, docLines } = buildSignature(moduleSchema, {
        positionalStart: 0,
    });
    const returnType = getFactoryReturnType(moduleSchema);

    const doc = jsDocComment(docLines, indent);
    const overload = (overloadArgs: string[], type: string) => [
        ...doc,
        `${indent}export function ${functionName}(${overloadArgs.join(', ')}): ${type};`,
    ];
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
    lines.push(...overload(args, returnType));

    return documented(
        moduleSchema.name,
        page('module', moduleSchema.name),
        ...lines,
    );
}

function renderInterface(classSpec: Schema, indent: string): LibText[] {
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
    lines.push(renderFactoryFunction(classSpec, indent));
    return lines;
}

/** The declarations of `tree`, the namespace of `path`. */
export function renderTree(
    tree: ModuleTree<Schema>,
    path: readonly string[] = [],
): LibText[] {
    const indent = '  '.repeat(path.length);
    const lines: LibText[] = [];

    for (const [segment, entry] of tree) {
        if (!(entry instanceof ModuleTree)) {
            lines.push(...renderInterface(entry, indent), '');
            continue;
        }
        const entryPath = [...path, segment];
        const name = entryPath.join('.');
        lines.push(
            documented(
                name,
                page('namespace', name),
                `${indent}export namespace ${segment} {`,
                ...renderTree(entry, entryPath),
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
