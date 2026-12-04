/** Milliseconds this thread spends on `run`, however busy the machine is. */
export function cpuTimeOf(run: () => void): number {
    const start = process.threadCpuUsage();
    run();
    const { system, user } = process.threadCpuUsage(start);
    return (system + user) / 1000;
}
