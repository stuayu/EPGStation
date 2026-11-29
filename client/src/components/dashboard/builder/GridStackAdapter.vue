<template>
    <div ref="root" class="grid-stack dash-builder-grid" :class="{ 'is-ready': isReady }">
        <slot></slot>
    </div>
</template>

<script lang="ts">
/**
 * GridStack 固有の API をこのコンポーネントに閉じ込める。
 *
 * 責務の分担:
 * - DOM (`.grid-stack-item` と中身) は Vue が描画する。GridStack は位置と寸法の計算・ドラッグ操作だけを担当する。
 * - 編集モードでだけ生成され、通常表示は CSS Grid (親が描画) を使う。ライブラリは動的 import で遅延読み込みする。
 * - 親は `key` に端末区分を付けて作り直す (列数が変わるとき GridStack の内部状態を引きずらない)。
 * - 表示中の要素を GridStack から外すときは `destroy(false)` で DOM を残し、DOM の削除は Vue に任せる。
 */
import { markRaw } from 'vue';
import { Component, Prop, Vue, Watch, toNative } from 'vue-facing-decorator';
import type { DashboardRect } from './DashboardEditOps';
import { DASHBOARD_CELL_HEIGHT_PX } from './DashboardEditOps';

/** GridStack に渡す 1 件分の情報 (親が Vue の描画と同じ値から作る) */
export interface GridAdapterItem {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    minW: number;
    minH: number;
    maxW: number;
    maxH: number;
}

/** 操作完了時に全件の矩形を返す */
export interface GridCommitPayload {
    rects: Map<string, DashboardRect>;
    pinnedId: string | null;
}

/** GridStack の型を Vue 側へ漏らさないための最小限の型 */
interface GridHandle {
    save(saveContent: boolean, saveGridOpt: boolean): unknown;
    engine: { nodes: { id?: string | number; x?: number; y?: number; w?: number; h?: number }[] };
    batchUpdate(flag?: boolean): unknown;
    removeAll(removeDOM?: boolean, triggerEvent?: boolean): unknown;
    makeWidget(el: HTMLElement, options: Record<string, number | string>): unknown;
    destroy(removeDOM?: boolean): unknown;
    on(event: 'dragstop' | 'resizestop', callback: (event: Event, el: HTMLElement) => void): unknown;
    setStatic(val: boolean): unknown;
}

const GRID_ITEM_SELECTOR = ':scope > .grid-stack-item';

@Component({
    emits: ['commit'],
})
class GridStackAdapter extends Vue {
    /** 列数 (端末区分で決まる。途中で変えない前提で、変えるときは親が key を変える) */
    @Prop({ required: true, type: Number })
    public columns!: number;

    /** 現在の配置。親の描画と一致させること */
    @Prop({ required: true, type: Array })
    public items!: GridAdapterItem[];

    /** 手の操作で動かすか (false なら位置の読み取りだけ) */
    @Prop({ default: true, type: Boolean })
    public editable!: boolean;

    /** タッチ端末向けにリサイズの取っ手を常に表示する */
    @Prop({ default: false, type: Boolean })
    public touchMode!: boolean;

    public isReady: boolean = false;

    /** GridStack のインスタンス。Vue の反応性に入れない (プロキシ化を避ける) */
    private grid: GridHandle | null = null;

    /** 親へ通知した直後は、その結果を GridStack に描き直させない */
    private suppressSync: boolean = false;
    private destroyed: boolean = false;

    public async mounted(): Promise<void> {
        const root = this.$refs.root as HTMLElement | undefined;
        if (!root) {
            return;
        }
        const [{ GridStack }] = await Promise.all([
            import('gridstack'),
            import('gridstack/dist/gridstack.min.css'),
        ]);
        if (this.destroyed) {
            return;
        }
        const grid = GridStack.init(
            {
                column: this.columns,
                cellHeight: DASHBOARD_CELL_HEIGHT_PX,
                // 通常表示 (CSS Grid) と同じ幾何にするため余白を 0 にし、内側の余白は親の描画で持たせる
                margin: 0,
                animate: true,
                // columnOpts (列数の自動変換) は指定しない。端末別レイアウトを勝手に変換させない
                staticGrid: !this.editable,
                draggable: { handle: '.dash-drag-handle', scroll: true },
                resizable: { handles: 'e,se,s,sw,w' },
                alwaysShowResizeHandle: this.touchMode ? true : false,
            },
            root,
        ) as unknown as GridHandle | null;
        if (!grid) {
            return;
        }
        // GridStack の内部状態を Vue の反応性プロキシに入れない
        this.grid = markRaw(grid);
        grid.on('dragstop', (_event, el) => this.commitFromGrid(el));
        grid.on('resizestop', (_event, el) => this.commitFromGrid(el));
        // init は DOM の属性を読むが、GridStack は読んだ後に gs-w などを消すため、以後は親の値で登録し直す
        this.resync();
        this.isReady = true;
    }

    public beforeUnmount(): void {
        this.destroyed = true;
        // DOM は Vue が外すので残す。イベント・監視だけ解放する
        this.grid?.destroy(false);
        this.grid = null;
    }

    /**
     * 親が items を書き換えたとき GridStack の内部状態を描き直す。
     * 自分の操作で親が更新された場合は再配置しない (ドラッグ中の見た目を保つため)。
     */
    @Watch('items', { deep: true, flush: 'post' })
    public onItemsChanged(): void {
        if (this.grid === null || this.suppressSync) {
            return;
        }
        this.resync();
    }

    /**
     * GridStack の登録を作り直す。DOM は触らない。
     * 位置とサイズは DOM の属性ではなく親の items から渡す (GridStack が読み取り後に gs-w などを消すため、
     * 属性を頼りにすると 2 回目以降の登録で寸法が失われる)。
     */
    public resync(): void {
        const grid = this.grid;
        const root = this.$refs.root as HTMLElement | undefined;
        if (!grid || !root) {
            return;
        }
        const byId = new Map(this.items.map(item => [item.id, item]));
        grid.batchUpdate(true);
        grid.removeAll(false, false);
        root.querySelectorAll<HTMLElement>(GRID_ITEM_SELECTOR).forEach(el => {
            const item = byId.get(el.dataset.widgetId ?? '');
            if (!item) {
                return;
            }
            grid.makeWidget(el, {
                id: item.id,
                x: item.x,
                y: item.y,
                w: item.w,
                h: item.h,
                minW: item.minW,
                minH: item.minH,
                maxW: item.maxW,
                maxH: item.maxH,
            });
        });
        grid.batchUpdate(false);
    }

    /**
     * ドラッグ・リサイズの終了時に全件の矩形を親へ返す
     * @param el 操作したウィジェットの要素
     */
    private commitFromGrid(el: HTMLElement): void {
        const grid = this.grid;
        if (!grid) {
            return;
        }
        const rects = new Map<string, DashboardRect>();
        for (const node of grid.engine.nodes) {
            if (node.id === undefined || node.x === undefined || node.y === undefined || node.w === undefined || node.h === undefined) {
                continue;
            }
            rects.set(String(node.id), { x: node.x, y: node.y, w: node.w, h: node.h });
        }
        const pinnedId = el.dataset.widgetId ?? null;
        this.suppressSync = true;
        this.$emit('commit', { rects, pinnedId } as GridCommitPayload);
        void this.$nextTick(() => {
            this.suppressSync = false;
        });
    }
}

export default toNative(GridStackAdapter);
</script>

<style lang="sass" scoped>
.dash-builder-grid
    position: relative
    width: 100%
    min-height: 100%
</style>
