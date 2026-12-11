import { useEffect, useState } from 'react';
import electronAPI from '../electronAPI';
import type {
    GridDeviceInfo,
    GridDevicesState,
} from '../../shared/grid/devices';

/** The grid that plays: the chosen one while connected, otherwise the first. */
function playingId({ devices, selected }: GridDevicesState): string | null {
    if (selected && devices.some((d) => d.id === selected)) return selected;
    return devices[0]?.id ?? null;
}

const describe = (d: GridDeviceInfo) =>
    `${d.id} — ${d.type} (${d.cols}×${d.rows})`;

/** The monome grids serialosc reports, and which of them plays. */
export function GridSettings() {
    const [state, setState] = useState<GridDevicesState | null>(null);

    useEffect(() => {
        let live = true;
        const off = electronAPI.grid.onDevices(setState);
        void electronAPI.grid.getDevices().then((initial) => {
            if (live) setState((current) => current ?? initial);
        });
        return () => {
            live = false;
            off();
        };
    }, []);

    const playing = state && playingId(state);

    return (
        <div className="settings-tab-content settings-section">
            <h3>Grid</h3>
            {!state || state.devices.length === 0 ? (
                <div className="device-info">
                    {state?.status === 'running'
                        ? 'No grid connected'
                        : 'Looking for serialosc…'}
                </div>
            ) : (
                <div className="grid-devices" role="radiogroup">
                    {state.devices.map((d) => (
                        <label
                            key={d.id}
                            className={`settings-toggle grid-device${d.id === playing ? ' selected' : ''}`}
                        >
                            <input
                                type="radio"
                                name="grid-device"
                                checked={d.id === playing}
                                onChange={() =>
                                    void electronAPI.grid.selectDevice(d.id)
                                }
                            />
                            {describe(d)}
                        </label>
                    ))}
                </div>
            )}
            <p className="settings-hint">
                monome grids connect through serialosc, which monome installs
                separately:{' '}
                <a
                    href="https://monome.org/docs/serialosc/setup/"
                    rel="noreferrer"
                    target="_blank"
                >
                    serialosc setup
                </a>
                .
            </p>
        </div>
    );
}
