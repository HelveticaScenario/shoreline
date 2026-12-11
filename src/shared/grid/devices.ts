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
    /** The id of the grid that plays; null plays the first one listed. */
    selected: string | null;
}
