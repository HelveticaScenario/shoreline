/**
 * Names the generated DSL lib gives the types it derives from modules, so
 * the lib generator and the editor's go-to-definition agree on them.
 */

/** The clock module, internal, and the global the DSL reads it through. */
export const CLOCK_MODULE = '_clock';
export const CLOCK_GLOBAL = '$clock';

/** The lib types of a pattern, each a root of `$cycle`'s outputs. */
export const PATTERN_TYPES: readonly string[] = ['Pattern', 'ScalePattern'];

/** Appended to a multi-output interface's name for its chained form. */
export const CHAINED_SUFFIX = 'Of';

/** The interface naming a multi-output module's outputs: `$lpf` is `LpfOutputs`. */
export function multiOutputInterfaceName(moduleSchema: {
    name: string;
}): string {
    const parts = moduleSchema.name
        .split('.')
        .filter((p: string) => p.length > 0);
    const baseName = parts[parts.length - 1];
    const bare = baseName.startsWith('$') ? baseName.slice(1) : baseName;
    return `${bare.charAt(0).toUpperCase()}${bare.slice(1)}Outputs`;
}

/**
 * The multi-output interface of `moduleSchema` as the type checker names it:
 * qualified by the namespaces the module is declared in. `_clock` is declared
 * at the top level.
 */
export function qualifiedMultiOutputInterfaceName(moduleSchema: {
    name: string;
}): string {
    const namespaces = moduleSchema.name
        .split('.')
        .filter((p: string) => p.length > 0)
        .slice(0, -1);
    return [...namespaces, multiOutputInterfaceName(moduleSchema)].join('.');
}

/**
 * The qualified name of the type a multi-output module's chain method
 * returns: the signal it was chained from with the module's outputs, each
 * typed as that signal too, so a chain from a bus or group stays one
 * through any output.
 */
export function chainedOutputsTypeName(moduleSchema: { name: string }): string {
    return `${qualifiedMultiOutputInterfaceName(moduleSchema)}${CHAINED_SUFFIX}`;
}
