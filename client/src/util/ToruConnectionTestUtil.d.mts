export declare const TORU_TEST_CREDENTIAL_KEYS: readonly ['username', 'password', 'mobileIdAuth', 'userId', 'deviceId', 'version'];

export interface ToruTestField {
    path: string;
}

export interface ToruTestResponse {
    result: string;
    reason: string;
}

export interface ToruTestMessage {
    type: 'success' | 'error';
    text: string;
}

export declare function buildToruTestCredentials(
    fields: readonly ToruTestField[] | null | undefined,
    read: (field: ToruTestField) => unknown,
): Record<string, string>;

export declare function describeToruTestResult(response: ToruTestResponse | null | undefined): ToruTestMessage;

export declare function describeToruTestError(status: number | null): ToruTestMessage;
