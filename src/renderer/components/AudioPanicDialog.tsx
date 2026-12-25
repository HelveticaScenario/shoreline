import { useEffect, useRef, useState } from 'react';
import electronAPI from '../electronAPI';
import { Badge, Button, Callout, Dialog } from './ui';
import './AudioPanicDialog.css';

const POLL_INTERVAL_MS = 500;

export function AudioPanicDialog() {
    const [panicked, setPanicked] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [restartError, setRestartError] = useState<string | null>(null);
    const [logDir, setLogDir] = useState<string | null>(null);
    const restartRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        let cancelled = false;
        const poll = () => {
            electronAPI.synthesizer
                .isAudioThreadPanicked()
                .then((p) => {
                    if (!cancelled) setPanicked(p);
                })
                .catch(() => {
                    /* transient IPC errors are ignored — next poll retries */
                });
        };
        poll();
        const id = setInterval(poll, POLL_INTERVAL_MS);
        return () => {
            cancelled = true;
            clearInterval(id);
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        electronAPI.synthesizer
            .panicLogDir()
            .then((dir) => {
                if (!cancelled) setLogDir(dir);
            })
            .catch(() => {
                /* fall back to no path shown */
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const handleRestart = async () => {
        setRestarting(true);
        setRestartError(null);
        try {
            await electronAPI.synthesizer.restartAudio();
            const stillPanicked =
                await electronAPI.synthesizer.isAudioThreadPanicked();
            setPanicked(stillPanicked);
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
