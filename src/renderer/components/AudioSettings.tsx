import { SelectSetting } from './SettingsControls';
import { Button, Callout } from './ui';
import { PREFERRED_SAMPLE_RATE } from './audioSettings/deviceOptions';
import { useAudioSettings } from './audioSettings/useAudioSettings';

interface AudioSettingsTabProps {
    isActive: boolean;
}

/**
 * Audio device choices. They take effect on Apply, since reopening the
 * streams interrupts the sound. An output selection of `null` follows the
 * system default output.
 */
export function AudioSettingsTab({ isActive }: AudioSettingsTabProps) {
    const {
        applyConfig,
        applying,
        error,
        hosts,
        isDirty,
        loading,
        options,
        refreshDeviceList,
        select,
        selection,
        unlistedInputName,
        unlistedOutputName,
        warning,
    } = useAudioSettings(isActive);
    const {
        bufferSizes,
        followedOutputDevice,
        inputDevices,
        outputDevices,
        sampleRates,
        selectedInputDevice,
        selectedOutputDevice,
        unlistedInputDeviceId,
        unlistedOutputDeviceId,
    } = options;

    return (
        <div className="settings-tab-content">
            {error && (
                <Callout tone="error" className="settings-tab-notice">
                    {error}
                </Callout>
            )}

            {warning && (
                <Callout tone="warning" className="settings-tab-notice">
                    {warning}
                </Callout>
            )}

            {loading ? (
                <div className="settings-tab-loading">Loading devices...</div>
            ) : (
                <>
                    <SelectSetting
                        label="Audio Host"
                        onApproach={refreshDeviceList}
                        value={selection.hostId || ''}
                        onChange={(value) => select({ hostId: value || null })}
                        options={hosts.map((h) => ({
                            label: h.hostName,
                            value: h.hostId,
                        }))}
                    />

                    <SelectSetting
                        label="Output Device"
                        onApproach={refreshDeviceList}
                        value={selection.outputDeviceId || ''}
                        onChange={(value) =>
                            select({ outputDeviceId: value || null })
                        }
                        options={[
                            {
                                label: `System Default${
                                    followedOutputDevice &&
                                    !followedOutputDevice.followsDefault
                                        ? ` (${followedOutputDevice.name})`
                                        : ''
                                }`,
                                value: '',
                            },
                            {
                                label: 'Devices',
                                options: [
                                    ...(unlistedOutputDeviceId
                                        ? [
                                              {
                                                  label: `${unlistedOutputName} (not connected)`,
                                                  value: unlistedOutputDeviceId,
                                              },
                                          ]
                                        : []),
                                    ...outputDevices
                                        .filter((d) => !d.followsDefault)
                                        .map((d) => ({
                                            label: `${d.name} (${d.outputChannels} ch)`,
                                            value: d.id,
                                        })),
                                ],
                            },
                        ]}
                        note={
                            selectedOutputDevice && (
                                <div className="device-info">
                                    {selectedOutputDevice.sampleRate} Hz,{' '}
                                    {selectedOutputDevice.outputChannels}{' '}
                                    channels
                                </div>
                            )
                        }
                    />

                    <SelectSetting
                        label="Input Device"
                        onApproach={refreshDeviceList}
                        value={selection.inputDeviceId || ''}
                        onChange={(value) =>
                            select({ inputDeviceId: value || null })
                        }
                        options={[
                            { label: 'None (No Input)', value: '' },
                            ...(unlistedInputDeviceId
                                ? [
                                      {
                                          label: `${unlistedInputName} (not connected)`,
                                          value: unlistedInputDeviceId,
                                      },
                                  ]
                                : []),
                            ...inputDevices.map((d) => ({
                                label: `${d.name} (${d.inputChannels} ch)${
                                    d.isDefault && !d.followsDefault
                                        ? ' (Default)'
                                        : ''
                                }`,
                                value: d.id,
                            })),
                        ]}
                        note={
                            selectedInputDevice && (
                                <div className="device-info">
                                    {selectedInputDevice.sampleRate} Hz,{' '}
                                    {selectedInputDevice.inputChannels} channels
                                </div>
                            )
                        }
                    />

                    <SelectSetting
                        label="Sample Rate"
                        value={selection.sampleRate || ''}
                        onChange={(value) =>
                            select({ sampleRate: Number(value) || null })
                        }
                        disabled={sampleRates.length === 0}
                        options={
                            sampleRates.length === 0
                                ? [
                                      {
                                          label: 'Select devices first',
                                          value: '',
                                      },
                                  ]
                                : sampleRates.map((rate) => ({
                                      label: `${rate} Hz`,
                                      value: String(rate),
                                  }))
                        }
                    />

                    <SelectSetting
                        label="Buffer Size"
                        value={selection.bufferSize || ''}
                        onChange={(value) =>
                            select({ bufferSize: Number(value) || null })
                        }
                        disabled={bufferSizes.length === 0}
                        options={
                            bufferSizes.length === 0
                                ? [
                                      {
                                          label: 'Select devices first',
                                          value: '',
                                      },
                                  ]
                                : bufferSizes.map((size) => ({
                                      label: `${size} samples (~${(
                                          (size /
                                              (selection.sampleRate ||
                                                  PREFERRED_SAMPLE_RATE)) *
                                          1000
                                      ).toFixed(1)} ms)`,
                                      value: String(size),
                                  }))
                        }
                    />

                    <div className="settings-section settings-row">
                        <span className="action-spacer" />
                        <Button
                            variant="primary"
                            onClick={applyConfig}
                            disabled={applying || !isDirty}
                        >
                            {applying ? 'Applying…' : 'Apply'}
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
}
