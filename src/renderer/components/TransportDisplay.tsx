import { useTransport } from '../app/transportStore';
import { executeCommand } from '../keybindings/commands';
import { KeyboardMidiButton } from './KeyboardMidiButton';
import { useCommandKeysText } from './KeyChips';
import { Badge } from './ui';

const TAP_TEMPO = 'shoreline.tapTempo';

interface TransportDisplayProps {
    onToggleLink?: (enabled: boolean) => void;
    linkDisabled?: boolean;
}

/** The tempo, which taps on the beat set. `bpm` is null before the engine has
 *  given one. */
function TempoButton({ bpm }: { bpm: number | null }) {
    const keys = useCommandKeysText(TAP_TEMPO);
    const tap = (event: Event) => executeCommand(TAP_TEMPO, undefined, event);
    const shown = bpm?.toFixed(0) ?? '---';
    return (
        <button
            type="button"
            className="transport-tempo"
            aria-label={`Tap tempo, ${bpm === null ? 'not set' : `${shown} BPM`}`}
            title={`Tempo (BPM). Click${keys ? `, or press ${keys},` : ''} on the beat to tap a new one.`}
            // A press lands on the beat; the click follows its release.
            onPointerDown={(event) => {
                if (event.button === 0) {
                    tap(event.nativeEvent);
                }
            }}
            // Enter held down clicks over and over, but is one tap.
            onKeyDown={(event) => {
                if (event.key === 'Enter' && event.repeat) {
                    event.preventDefault();
                }
            }}
            // Only a key's click has no pointer press before it.
            onClick={(event) => {
                if (event.detail === 0) {
                    tap(event.nativeEvent);
                }
            }}
        >
            {shown}
        </button>
    );
}

export function TransportDisplay({
    onToggleLink,
    linkDisabled = false,
}: TransportDisplayProps) {
    // Subscribes directly to the per-frame transport store, so only this
    // component re-renders on each frame — not the App tree.
    const transport = useTransport();
    if (!transport) {
        return (
            <div className="transport-display">
                <TempoButton bpm={null} />
                <span className="transport-position transport-dim">---.--</span>
                <KeyboardMidiButton />
            </div>
        );
    }

    const {
        bpm,
        timeSigNumerator,
        timeSigDenominator,
        bar,
        beatInBar,
        hasQueuedUpdate,
        linkPendingStart,
    } = transport;

    // Display bar as 1-indexed
    const displayBar = bar + 1;
    // Beat is 0-indexed in the data, display as 1-indexed
    const displayBeat = beatInBar + 1;

    // Beat indicator pips
    const pips: boolean[] = [];
    for (let i = 0; i < timeSigNumerator; i++) {
        pips.push(i === beatInBar);
    }

    return (
        <div className="transport-display">
            <TempoButton bpm={bpm} />

            {/* Time signature */}
            <span
                className="transport-timesig transport-dim"
                title="Time signature"
            >
                {timeSigNumerator}/{timeSigDenominator}
            </span>

            {/* Bar.Beat position */}
            <span className="transport-position" title="Bar.Beat">
                {displayBar}.{displayBeat}
            </span>

            {/* Beat pips */}
            <span className="transport-pips" title="Beat position">
                {pips.map((active, i) => (
                    <span
                        key={i}
                        className={`transport-pip${active ? ' active' : ''}`}
                    />
                ))}
            </span>

            {/* Link toggle with phase indicator */}
            <button
                className={`transport-link${!linkDisabled && transport.linkEnabled ? ' active' : ''}`}
                disabled={linkDisabled}
                onClick={() => {
                    if (!linkDisabled) {
                        onToggleLink?.(!transport.linkEnabled);
                    }
                }}
                title={
                    linkDisabled
                        ? 'Ableton Link is disabled during multiplayer sessions'
                        : transport.linkEnabled
                          ? `Link active (${transport.linkPeers} peer${transport.linkPeers !== 1 ? 's' : ''})`
                          : 'Enable Ableton Link'
                }
            >
                {!linkDisabled && transport.linkEnabled && (
                    <span
                        className="transport-link-phase"
                        style={{
                            width: `${(transport.linkPhase ?? 0) * 100}%`,
                        }}
                    />
                )}
                {/* Two layered labels with clip-path masks for split text color */}
                {!linkDisabled && transport.linkEnabled ? (
                    <>
                        {/* Invisible copy in normal flow to maintain button size */}
                        <span
                            className="transport-link-label"
                            aria-hidden="true"
                            style={{ visibility: 'hidden' }}
                        >
                            Link
                            {transport.linkPeers > 0 && (
                                <span className="transport-link-peers">
                                    {transport.linkPeers}
                                </span>
                            )}
                        </span>
                        {/* Dark text over the filled region */}
                        <span
                            className="transport-link-label filled"
                            style={{
                                clipPath: `inset(0 ${100 - (transport.linkPhase ?? 0) * 100}% 0 0)`,
                            }}
                        >
                            Link
                            {transport.linkPeers > 0 && (
                                <span className="transport-link-peers">
                                    {transport.linkPeers}
                                </span>
                            )}
                        </span>
                        {/* Accent text over the unfilled region */}
                        <span
                            className="transport-link-label unfilled"
                            style={{
                                clipPath: `inset(0 0 0 ${(transport.linkPhase ?? 0) * 100}%)`,
                            }}
                        >
                            Link
                            {transport.linkPeers > 0 && (
                                <span className="transport-link-peers">
                                    {transport.linkPeers}
                                </span>
                            )}
                        </span>
                    </>
                ) : (
                    <span className="transport-link-label">Link</span>
                )}
            </button>

            <KeyboardMidiButton />

            {/* Armed-start indicator: start requested, waiting for next Link bar */}
            {!linkDisabled && linkPendingStart && (
                <Badge
                    tone="info"
                    className="transport-armed"
                    title="Waiting for Link bar boundary to start"
                >
                    ⧗
                </Badge>
            )}

            {/* Queued update indicator */}
            {hasQueuedUpdate && (
                <Badge tone="warning" title="Update queued">
                    Q
                </Badge>
            )}
        </div>
    );
}
