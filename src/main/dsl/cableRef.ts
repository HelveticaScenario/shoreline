import { isPlainObject } from './plainObject';

/** True for a cable reference in a patch graph's params. */
export function isCableRef(
    value: unknown,
): value is { type: 'cable'; module: string; port: string } {
    if (!isPlainObject(value)) {
        return false;
    }
    return (
        value.type === 'cable' &&
        typeof value.module === 'string' &&
        typeof value.port === 'string'
    );
}
