/** A node of the JSON schema of a module's params. */
export interface JSONSchema {
    readonly type?: string | readonly string[];
    readonly $ref?: string;
    readonly oneOf?: readonly JSONSchema[];
    readonly anyOf?: readonly JSONSchema[];
    readonly allOf?: readonly JSONSchema[];
    readonly enum?: readonly unknown[];
    readonly const?: unknown;
    readonly properties?: Readonly<Record<string, JSONSchema | undefined>>;
    readonly required?: readonly string[];
    readonly items?: JSONSchema;
    readonly prefixItems?: readonly JSONSchema[];
    readonly $defs?: Readonly<Record<string, JSONSchema | undefined>>;
    readonly title?: string;
    readonly description?: string;
    readonly default?: unknown;
    readonly format?: string;
    readonly minimum?: number;
    readonly maximum?: number;
    /** The `#[input]` metadata of a signal nested in a param. */
    readonly 'x-signal'?: unknown;
}

/** The `$defs` that hold a signal. A `PolySignal` or `LaneSum` is also an
 *  array of `Signal`s. */
export const SIGNAL_DEFS: ReadonlySet<string> = new Set([
    'LaneSum',
    'PolySignal',
    'Signal',
]);

const DEFS = '#/$defs/';

/** The name of the `$def` that `schema` refers to. */
export function refName({ $ref }: JSONSchema): string | null {
    return $ref?.startsWith(DEFS) ? $ref.slice(DEFS.length) : null;
}

/** The schemas `schema` puts together, one of which its values match. */
export function branches({ anyOf, oneOf }: JSONSchema): readonly JSONSchema[] {
    return anyOf ?? oneOf ?? [];
}
