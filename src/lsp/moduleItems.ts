import type { ModuleSchema } from '@modular/core';
import { nodesAt, oncePer } from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { signalSiteTablesOf } from './siteTables';

/** The modules of each namespace, and the ones of each that are chain methods. */
const moduleGroups = oncePer((schemas: readonly ModuleSchema[]) => {
    const groups = new Map<string, Set<string>>();
    const add = (group: string, name: string) =>
        groups.set(group, (groups.get(group) ?? new Set()).add(name));
    const { modules } = signalSiteTablesOf(schemas);
    for (const { name } of schemas) {
        if (!name.startsWith('$')) {
            continue;
        }
        const leafStart = name.lastIndexOf('.') + 1;
        const namespace = name.slice(0, leafStart);
        add(namespace, name.slice(leafStart));
        if (modules[name].chainable) {
            add(`chain ${namespace}`, name.slice(leafStart || 1));
        }
    }
    return [...groups.values()];
});

/** Whether the patch has a `name` of its own that can be used at `offset`. */
function isPatchName(
    { parsed, scopes }: OpenDocumentState,
    name: string,
    offset: number,
): boolean {
    const node = nodesAt(parsed.program, offset).at(-1) ?? parsed.program;
    return scopes.lookUp(name, node) !== null;
}

/**
 * Whether a label in the completion list `labels`, asked for at `offset`, names
 * a module of the DSL. The patch's own names can be the same as a module's.
 */
export function moduleLabels(
    schemas: readonly ModuleSchema[],
    doc: OpenDocumentState,
    offset: number,
    labels: ReadonlySet<string>,
): (label: string) => boolean {
    const sl2 = doc.parsed.dialect === 'sl2';
    const listed = moduleGroups(schemas)
        .map((group) => {
            if (!sl2 || !group.has('$cycle')) {
                return group;
            }
            const next = new Set(group);
            next.delete('$cycle');
            return next;
        })
        .filter((group) => group.size > 0 && group.isSubsetOf(labels));
    return (label) =>
        listed.some((group) => group.has(label)) &&
        !(label.startsWith('$') && isPatchName(doc, label, offset));
}
