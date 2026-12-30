/** 個別リクエストが成功しても、トランザクションが確定するまでは結果を返さない。 */
export function runIndexedDbTransaction<T>(
    transaction: IDBTransaction,
    run: (setResult: (value: T) => void) => void,
): Promise<T> {
    return new Promise((resolve, reject) => {
        let result: T;
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
        try {
            run(value => { result = value; });
        } catch (error) {
            transaction.abort();
            reject(error);
        }
    });
}
