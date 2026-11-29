/**
 * ダッシュボードビルダーの下書きと undo / redo を管理する。
 * 永続化・revision・競合判定は持たない (親コンポーネントの責務)。
 * 保持するスナップショットは変更しない前提で扱う (編集操作は新しいオブジェクトを返す)。
 */
import type { DashboardDevice } from './DashboardBuilderTypes';
import { DASHBOARD_DEVICES } from './DashboardBuilderTypes';
import type { DashboardLayouts } from './DashboardEditOps';

const HISTORY_LIMIT = 100;

const cloneLayouts = (layouts: DashboardLayouts): DashboardLayouts => JSON.parse(JSON.stringify(layouts)) as DashboardLayouts;

export class DashboardEditSession {
    private baseline: DashboardLayouts;
    private current: DashboardLayouts;
    private past: DashboardLayouts[] = [];
    private future: DashboardLayouts[] = [];
    private readonly restorations = new WeakMap<DashboardLayouts, readonly DashboardDevice[]>();

    /**
     * @param initial 編集の出発点 (保存済みの内容)
     */
    constructor(initial: DashboardLayouts) {
        this.baseline = cloneLayouts(initial);
        this.current = cloneLayouts(initial);
    }

    /** 現在の下書き */
    public get layouts(): DashboardLayouts {
        return this.current;
    }

    public get canUndo(): boolean {
        return this.past.length > 0;
    }

    public get canRedo(): boolean {
        return this.future.length > 0;
    }

    /**
     * 下書きを差し替える。内容が同じなら履歴に積まない。
     * @return 変更があったか
     */
    public commit(next: DashboardLayouts): boolean {
        const restored = this.restoredDevices().filter(device => JSON.stringify(next[device]) === JSON.stringify(this.current[device]));
        return this.commitSnapshot(next, restored);
    }

    /** 指定端末だけ初期値へ戻し、ほかの編集内容は保つ。 */
    public restore(defaults: DashboardLayouts, devices: readonly DashboardDevice[]): boolean {
        const next = { ...this.current };
        const cloned = cloneLayouts(defaults);
        for (const device of devices) {
            next[device] = cloned[device];
        }
        const restored = DASHBOARD_DEVICES.filter(device => devices.includes(device) || this.restoredDevices().includes(device));
        return this.commitSnapshot(next, restored);
    }

    /** 現在の下書きで初期値への復帰を指示した端末。 */
    public restoredDevices(): readonly DashboardDevice[] {
        return this.restorations.get(this.current) ?? [];
    }

    private commitSnapshot(next: DashboardLayouts, restored: readonly DashboardDevice[]): boolean {
        if (JSON.stringify(next) === JSON.stringify(this.current) && JSON.stringify(restored) === JSON.stringify(this.restoredDevices())) {
            return false;
        }
        this.past.push(this.current);
        if (this.past.length > HISTORY_LIMIT) {
            this.past.shift();
        }
        this.restorations.set(next, restored);
        this.current = next;
        this.future = [];
        return true;
    }

    /** 1 つ前の下書きへ戻す */
    public undo(): boolean {
        const previous = this.past.pop();
        if (!previous) {
            return false;
        }
        this.future.push(this.current);
        this.current = previous;
        return true;
    }

    /** undo した操作をやり直す */
    public redo(): boolean {
        const next = this.future.pop();
        if (!next) {
            return false;
        }
        this.past.push(this.current);
        this.current = next;
        return true;
    }

    /** 保存済みの内容と比べて未保存の変更があるか */
    public isDirty(): boolean {
        return this.changedDevices().length > 0;
    }

    /** 保存済みの内容から変わった端末区分 */
    public changedDevices(): DashboardDevice[] {
        return DASHBOARD_DEVICES.filter(device => this.restoredDevices().includes(device) || JSON.stringify(this.baseline[device]) !== JSON.stringify(this.current[device]));
    }

    /**
     * 保存後・再読込後に基準を置き換える。履歴は消す。
     * @param layouts 新しい基準 (保存済みの内容)
     */
    public rebase(layouts: DashboardLayouts): void {
        this.baseline = cloneLayouts(layouts);
        this.current = cloneLayouts(layouts);
        this.past = [];
        this.future = [];
    }
}
