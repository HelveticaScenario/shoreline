/** A grid serialosc reports, as Settings lists it. */
export interface GridDeviceInfo {
    id: string;
    type: string;
    cols: number;
    rows: number;
}

export interface GridDevicesState {
    /**
     * Whether serialosc has answered. It answers only once it has a grid to
     * report, so `searching` also covers serialosc running with none plugged in.
     */
    status: 'searching' | 'running';
    devices: GridDeviceInfo[];
    /** The grid chosen in Settings, connected or not; null for none. */
    selected: string | null;
}

/** The grid that plays: the chosen one while connected, otherwise the first. */
export function playingGrid({
    devices,
    selected,
}: GridDevicesState): GridDeviceInfo | null {
    return devices.find(({ id }) => id === selected) ?? devices[0] ?? null;
}
