export default interface IServiceServer {
    stopContinuationPreviews?(): Promise<boolean>;
    stopListening(): void;
    start(beforeServing?: () => Promise<void>): Promise<void>;
}
