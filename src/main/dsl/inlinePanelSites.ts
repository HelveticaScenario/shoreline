import type { PatchLocation } from '@shoreline/lang';

interface PanelModule {
    id: string;
    moduleType: string;
    params: Record<string, unknown>;
}

/** Where one module's panel sits, and whether it may edit code. */
export interface PanelSite<M> {
    module: M;
    zoneLocation?: PatchLocation;
    /**
     * The call's location when it is this module's alone; instances sharing
     * a call site (a loop or helper) get none, since a source edit there
     * would rewrite every instance.
     */
    sourceLocation?: PatchLocation;
}

/** The modules of `moduleType` showing a panel: all but `ui: false` ones. */
export function panelSites<M extends PanelModule>(
    modules: Iterable<M>,
    moduleType: string,
    locations: Map<string, PatchLocation>,
): PanelSite<M>[] {
    const wanted = [...modules].filter(
        (m) => m.moduleType === moduleType && m.params.ui !== false,
    );
    const perSite = new Map<number, number>();
    for (const { id } of wanted) {
        const offset = locations.get(id)?.offset;
        if (offset !== undefined) {
            perSite.set(offset, (perSite.get(offset) ?? 0) + 1);
        }
    }
    return wanted.map((module) => {
        const zoneLocation = locations.get(module.id);
        return {
            module,
            sourceLocation:
                zoneLocation && perSite.get(zoneLocation.offset) === 1
                    ? zoneLocation
                    : undefined,
            zoneLocation,
        };
    });
}
