import type { DocsTarget } from '../../languageTooling';

/** A docs target as `<kind> <name>`. */
export const page = (target: DocsTarget | null) =>
    target && `${target.symbolType} ${target.name}`;
