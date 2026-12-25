import { useRef, useState } from 'react';
import electronAPI from '../electronAPI';
import { useAudioPanicked, usePanicLogDir } from '../queries/engine';
import { Badge, Button, Callout, Dialog } from './ui';
import './AudioPanicDialog.css';

export function AudioPanicDialog() {
    const { data: panicked = false, refetch: recheck } = useAudioPanicked();
    const { data: logDir } = usePanicLogDir();
    const [restarting, setRestarting] = useState(false);
    const [restartError, setRestartError] = useState<string | null>(null);
    const restartRef = useRef<HTMLButtonElement>(null);

    const handleRestart = async () => {
        setRestarting(true);
        setRestartError(null);
        try {
            await electronAPI.synthesizer.restartAudio();
            await recheck({ throwOnError: true });
        } catch (e) {
            setRestartError(e instanceof Error ? e.message : String(e));
        }
        setRestarting(false);
    };

    return (
        <Dialog
            open={panicked}
            role="alertdialog"
            tone="danger"
            size="md"
            dismissible={false}
            title="Audio engine crashed"
            headerActions={<Badge tone="error">ALERT</Badge>}
            initialFocus={restartRef}
            panelClassName="audio-panic-panel"
            footer={
                <Button
                    variant="danger-solid"
                    onClick={handleRestart}
                    disabled={restarting}
                    ref={restartRef}
                >
                    {restarting ? 'Restarting…' : 'Restart Audio'}
                </Button>
            }
        >
            <p className="audio-panic-copy">
                The audio thread hit an unrecoverable error and is now silent.
                {logDir && (
                    <>
                        {' '}
                        A panic log was written to{' '}
                        <button
                            type="button"
                            className="audio-panic-log-link"
                            onClick={() => {
                                void electronAPI.shell.openPath(logDir);
                            }}
                            title={`Open ${logDir} in your file manager`}
                        >
                            <code>{logDir}</code>
                        </button>
                        .
                    </>
                )}
            </p>
            <p className="audio-panic-copy">
                Restart the audio engine to resume playback.
            </p>
            {restartError && (
                <Callout tone="error" className="audio-panic-error">
                    Restart failed: {restartError}
                </Callout>
            )}
        </Dialog>
    );
}
