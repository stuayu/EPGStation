export interface HardwareEncoderProcessResult {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    /** 制限時間内に終了せず強制終了した。プロセス自体は起動できている。 */
    timedOut?: boolean;
    /** プロセスを起動できなかった (ENOENT 等)。再試行しても結果は変わらない。 */
    spawnFailed?: boolean;
}

export default interface IHardwareEncoderProcessExecutor {
    run(command: string, args: readonly string[], timeoutMs: number): Promise<HardwareEncoderProcessResult>;
}
