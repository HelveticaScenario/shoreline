interface PanelModule {
    id: string;
    moduleType: string;
    params: Record<string, unknown>;
}

/** Where one module's panel sits, and whether it may edit code. */
export interface PanelSite<M> {
    module: M;
    zoneLocation?: { line: number; column: number };
    /**
     * The call's location when it is this module's alone; instances sharing
     * a call site (a loop or helper) get none, since a source edit there
     * would rewrite every instance.
     */
    sourceLocation?: { line: number; column: number };
}

/** The modules of `moduleType` showing a panel: all but `ui: false` ones. */
export function panelSites<M extends PanelModule>(
    modules: Iterable<M>,
    moduleType: string,
    locations: Map<string, { line: number; column: number }>,
): PanelSite<M>[] {
    const wanted = [...modules].filter(
        (m) => m.moduleType === moduleType && m.params.ui !== false,
    );
    const siteKey = (id: string) => {
        const loc = locations.get(id);
        return loc ? `${loc.line}:${loc.column}` : null;
    };
    const perSite = new Map<string, number>();
    for (const m of wanted) {
        const key = siteKey(m.id);
        if (key) {
            perSite.set(key, (perSite.get(key) ?? 0) + 1);
        }
    }
    return wanted.map((module) => {
        const loc = locations.get(module.id);
        const zoneLocation = loc
            ? { column: loc.column, line: loc.line }
            : undefined;
        return {
            module,
            sourceLocation:
                zoneLocation && perSite.get(siteKey(module.id)!) === 1
                    ? zoneLocation
                    : undefined,
            zoneLocation,
        };
    });
}
