import { randomUUID } from 'node:crypto';
import type { ReferenceJournal } from './RecordingReferenceJournal';

/** nullは録画ID未確定の操作・全体cleanup用のワイルドカード。 */
type Scope = number | null;
interface Reader {
    scope: Scope;
    state: 'resolving' | 'verifying' | 'granted';
    /** 自動処理 (自動削除・cleanup) だけを止め、利用者の削除要求は通す。 */
    advisory?: boolean;
}
export interface ExclusiveOptions {
    /** 利用者が指定した録画の削除。過去の保留と advisory の参照は無視する。 */
    userRequest?: boolean;
}
const validScope = (scope: Scope): boolean => scope === null || (Number.isSafeInteger(scope) && scope > 0);
const overlaps = (a: Scope, b: Scope): boolean => a === null || b === null || a === b;
// 録画IDの無い参照が指すのは、アプリが unlink しない外部登録ファイル、所属の確定しない動画、
// 新規作成中の録画だけ。同じ実体を指す管理側の行は削除時の共有パス検査が拒否する。
// そのため録画単位の排他とは競合せず、全体 cleanup (null の排他) とだけ競合する。
const conflicts = (writer: Scope, reader: Scope): boolean => writer === null || writer === reader;

/** 単一Operator内の録画単位共有参照・排他。期限切れで稼働中の参照を解放しない。 */
export class RecordingFileReferences {
    private readonly readers = new Map<object, Map<string, Reader>>();
    private readonly writers = new Map<symbol, Scope>();
    // Service exit does not prove that its spawned ffmpeg/encoder descendants
    // have exited. Hold affected scopes without automatic clearance.
    private readonly retiredScopes = new Set<Scope>();
    private readonly serviceOwners = new Map<object, string>();
    private journal: ReferenceJournal | undefined;
    /** 台帳が使えないときは参照管理そのものを止め、main と同じに動かす。 */
    private disabled = false;
    private journalConfigured = false;

    public initializeJournal(journal: ReferenceJournal): void {
        if (this.journalConfigured || this.isBusy()) throw new Error('RecordingReferenceJournalAlreadyInitialized');
        this.journalConfigured = true;
        this.journal = journal;
        try {
            for (const scope of journal.load()) {
                if (!validScope(scope)) throw new Error('RecordingReferenceJournalInvalidScope');
                this.hold(scope);
            }
        } catch (err) {
            this.failJournal();
            throw err;
        }
    }
    public failJournal(): void {
        this.journalConfigured = true;
        this.disabled = true;
        this.retiredScopes.clear();
    }
    public isAvailable(): boolean {
        return !this.disabled;
    }
    public registerServiceOwner(owner: object): void {
        if (!this.serviceOwners.has(owner)) this.serviceOwners.set(owner, randomUUID());
    }
    private hold(scope: Scope): void {
        // 所属不明の保留があっても、個別の録画IDは捨てない (件数は台帳の行数上限で抑えられる)
        this.retiredScopes.add(scope);
    }
    private addShared(owner: object, token: string, scope: Scope): boolean {
        return this.reserve(owner, token, { scope, state: 'granted' });
    }
    /** 排他中でも必ず取得し、以後の排他だけを止める。元の処理を失敗させたくない読み込み用。 */
    public share(scope: Scope): () => void {
        const owner = {};
        this.addShared(owner, '00000000-0000-0000-0000-000000000000', scope);
        return () => {
            this.readers.delete(owner);
        };
    }
    private persistGrant(owner: object, token: string, scope: Scope): boolean {
        const id = this.serviceOwners.get(owner);
        if (id === undefined || !this.journalConfigured || this.disabled) return true;
        if (this.journal === undefined) return false;
        try {
            this.journal.grant(id, token, scope);
            return true;
        } catch (err) {
            this.failJournal();
            this.report(err);
            return true;
        }
    }
    private report(err: unknown): void {
        this.onFailure?.(err);
    }
    /** 稼働中に台帳へ書けなくなったことを記録するための通知先。 */
    public onFailure: ((err: unknown) => void) | undefined;
    public isRetired(scope: Scope): boolean {
        return [...this.retiredScopes].some(other => other !== null && overlaps(other, scope));
    }

    private hasWriter(scope: Scope): boolean {
        if (this.disabled) return false;
        return [...this.writers.values()].some(writer => conflicts(writer, scope));
    }
    private reserve(owner: object, token: string, reader: Reader): boolean {
        if (!/^[a-f0-9-]{36}$/.test(token)) return false;
        let tokens = this.readers.get(owner);
        if (tokens === undefined) {
            tokens = new Map<string, Reader>();
            this.readers.set(owner, tokens);
        }
        if (tokens.size >= 4096 || tokens.has(token)) return false;
        tokens.set(token, reader);
        return true;
    }
    public acquire(owner: object, token: string, scope: Scope = null, options: { advisory?: boolean } = {}): boolean {
        if (!validScope(scope) || this.hasWriter(scope)) return false;
        const existing = this.readers.get(owner)?.get(token);
        if (existing !== undefined) return existing.state === 'granted' && existing.scope === scope;
        const reader: Reader = { scope, state: 'verifying', advisory: options.advisory };
        if (!this.reserve(owner, token, reader)) return false;
        if (!this.persistGrant(owner, token, scope)) {
            this.release(owner, token);
            return false;
        }
        reader.state = 'granted';
        return true;
    }
    /** パスには触れずDBで所属を照会。解放済みtokenは非同期完了後も復活させない。 */
    public async acquireResolved(owner: object, token: string, resolveScope: () => Promise<Scope>): Promise<boolean> {
        const reader: Reader = { scope: null, state: 'resolving' };
        if (!this.reserve(owner, token, reader)) return false;
        const current = (): boolean => this.readers.get(owner)?.get(token) === reader;
        let confirmed = false;
        try {
            const scope = await resolveScope();
            if (!current() || !validScope(scope) || this.hasWriter(scope)) return false;
            reader.scope = scope;
            reader.state = 'verifying';
            // 参照を取得した状態で所属が変わっていないことを確認する。
            if ((await resolveScope()) !== scope || !current() || this.hasWriter(scope)) return false;
            if (!this.persistGrant(owner, token, scope)) return false;
            reader.state = 'granted';
            confirmed = true;
            return true;
        } finally {
            if (!confirmed && current()) this.release(owner, token);
        }
    }
    public release(owner: object, token: string): void {
        const tokens = this.readers.get(owner);
        const reader = tokens?.get(token);
        const id = this.serviceOwners.get(owner);
        if (reader?.state === 'granted' && id !== undefined && this.journalConfigured && !this.disabled) {
            try {
                this.journal?.release(id, token);
            } catch (err) {
                this.failJournal();
                this.report(err);
            }
        }
        tokens?.delete(token);
        if (tokens?.size === 0) this.readers.delete(owner);
    }
    public releaseOwner(owner: object): void {
        if (this.serviceOwners.has(owner)) this.retireServiceOwner(owner);
        else this.readers.delete(owner);
    }

    /** Service の正常終了・Operator 自身による停止。台帳からも外し、保留を残さない。 */
    public releaseServiceOwner(owner: object): void {
        for (const token of [...(this.readers.get(owner)?.keys() ?? [])]) {
            try {
                this.release(owner, token);
            } catch {
                // 台帳へ書けない場合は release 内で台帳の障害として扱い済み
            }
        }
        this.readers.delete(owner);
        this.serviceOwners.delete(owner);
    }
    public releaseServiceOwners(): void {
        for (const owner of [...this.serviceOwners.keys()]) this.releaseServiceOwner(owner);
    }

    /** Service only: preserve granted refs on exit, never trust a new owner's release.
     * Pending/verifying requests cannot have authorized any work in the child. */
    public retireServiceOwner(owner: object): void {
        const tokens = this.readers.get(owner);
        this.readers.delete(owner);
        this.serviceOwners.delete(owner);
        if (tokens === undefined) return;
        for (const reader of tokens.values()) {
            if (reader.state === 'granted') this.hold(reader.scope);
        }
    }
    public retiredStatus(): { all: boolean; recordedIds: number[]; journalUnavailable?: boolean } {
        return {
            all: this.retiredScopes.has(null),
            recordedIds: [...(this.retiredScopes.has(null) ? [] : this.retiredScopes)]
                .filter((scope): scope is number => scope !== null)
                .sort((a, b) => a - b),
            ...(this.disabled ? { journalUnavailable: true } : {}),
        };
    }
    /** scope の排他と競合する参照があるか。null は全体 cleanup。 */
    public hasReaders(scope: Scope = null, options: ExclusiveOptions = {}): boolean {
        if (this.disabled) return false;
        if (options.userRequest !== true && this.isRetired(scope)) return true;
        for (const tokens of this.readers.values()) {
            for (const reader of tokens.values()) {
                if (reader.state === 'resolving' || !conflicts(scope, reader.scope)) continue;
                if (options.userRequest === true && reader.advisory === true) continue;
                return true;
            }
        }
        return false;
    }
    public isBusy(): boolean {
        if (this.disabled) return false;
        return this.writers.size > 0 || this.readers.size > 0 || this.retiredScopes.size > 0;
    }
    public tryExclusive(scope: Scope = null, options: ExclusiveOptions = {}): (() => void) | null {
        if (this.disabled) return validScope(scope) ? () => {} : null;
        const busyWriter = [...this.writers.values()].some(other => overlaps(other, scope));
        if (!validScope(scope) || busyWriter || this.hasReaders(scope, options)) return null;
        const token = Symbol();
        this.writers.set(token, scope);
        return () => {
            this.writers.delete(token);
        };
    }
    public async exclusively<T>(scope: Scope, operation: () => Promise<T>, options: ExclusiveOptions = {}): Promise<T> {
        const release = this.tryExclusive(scope, options);
        if (release === null) throw new Error('RecordingFileReferenceBusy');
        try {
            return await operation();
        } finally {
            release();
        }
    }
}
export const recordingFileReferences = new RecordingFileReferences();
