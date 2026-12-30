/** Created only by the capacity check before constructing any child. */
export class NoEncodeSlotBeforeSpawn extends Error {
    constructor() {
        super('EncodeProcessManageModelCreateError');
    }
}

/** The source/configuration check failed before process construction was entered. */
export class EncodePreflightRejected extends Error {
    constructor(err: unknown) {
        super(err instanceof Error ? err.message : 'EncodePreflightRejected');
    }
}
