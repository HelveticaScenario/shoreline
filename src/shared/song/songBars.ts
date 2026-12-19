/** The transport readings a song counts bars by. */
export interface BarReading {
    bar: number;
    barPhase: number;
    sessionBar: number;
    sessionClockActive: boolean;
}

/**
 * The engine's bar position as a song counts it: the session bar under a
 * session clock, else completed bars plus phase, which `at_bar` counts too.
 */
export const engineBar = (transport: BarReading): number =>
    transport.sessionClockActive
        ? transport.sessionBar
        : transport.bar + transport.barPhase;
