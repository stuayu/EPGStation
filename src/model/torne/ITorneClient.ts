export interface TorneCredentials {
    username: string;
    password: string;
    mobileIdAuth: string;
    userId: string;
    deviceId: string;
    version: string;
}

export interface TorneClientOptions {
    credentials: TorneCredentials;
    timeoutMs?: number;
}

export interface ITorneClient {
    fetchRegion(regionId: number, startDate: Date, durationDays: number): Promise<Buffer>;
}
