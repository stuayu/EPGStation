import { KeyboardShortcutAction, VIDEO_SHORTCUTS } from '../../../../src/util/VideoShortcutUtil';
export type { KeyboardShortcutAction } from '../../../../src/util/VideoShortcutUtil';

/**
 * 視聴画面のキーボードショートカット (document の capture 段階で横取りする)
 *
 * 方針:
 * - 既存のキー (BaseVideo.handleExtraHotkey / DPlayer / src/util/VideoShortcutUtil.ts の一覧) は奪わない。
 *   ここにあるのは既存に無いキーの別名だけ (K=再生/停止、M=ミュート、P=PiP、N=次話 (録画のみ))
 * - 定義は KeyboardEvent.code (物理キー) で持つ。Ctrl / Alt / Meta / Shift 付きは対象外
 * - 入力欄・選択欄・contenteditable・Vuetify の入力フィールドにフォーカスがあるときは横取りしない
 * - IME 変換中 (isComposing / keyCode 229) は無視する
 * - 処理したキーは stopPropagation する。DPlayer の document の hotkey や NextUpPanel の N キーと二重に動かないため
 * - 押しっぱなしの繰り返し (event.repeat) は、repeatable の定義だけ動かす (既定は動かさない)
 * - ヘルプの表記と説明は src/util/VideoShortcutUtil.ts の VIDEO_SHORTCUTS (code で対応付ける) が正
 * - Document PiP 窓の document にも同じ listener を付けられる (attachPictureInPictureDocument)
 */

/** 再生種別。ライブと録画で使える操作が違う */
export type KeyboardShortcutKind = 'live' | 'recorded';

/** 定義の対象。both はライブ・録画の両方 */
export type KeyboardShortcutTarget = KeyboardShortcutKind | 'both';

export interface KeyboardShortcutDefinition {
    action: KeyboardShortcutAction;
    // KeyboardEvent.code (物理キー位置)。VIDEO_SHORTCUTS の code と対応する
    code: string;
    // 押しっぱなしの繰り返しで動かすか
    repeatable: boolean;
    target: KeyboardShortcutTarget;
}

/** ショートカットの定義一覧 (既存に無いキーの別名だけ) */
export const KEYBOARD_SHORTCUT_DEFINITIONS: readonly KeyboardShortcutDefinition[] = VIDEO_SHORTCUTS.flatMap(item => {
    if (item.code === undefined || item.action === undefined) return [];
    return [{ action: item.action, code: item.code, repeatable: false, target: item.recordedOnly === true ? 'recorded' as const : 'both' as const }];
});

/** 判定に必要な KeyboardEvent の項目 */
export interface KeyboardShortcutEventLike {
    code: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    keyCode?: number;
}

/** 入力欄かどうかの判定に必要な要素の項目 (テストで差し替えられるよう最小限) */
export interface KeyboardTargetLike {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
}

// 入力を受け付ける要素。Vuetify の入力部品は内部の input が対象になるが、念のため枠も見る
const EDITABLE_TARGET_SELECTOR = '[contenteditable]:not([contenteditable="false"]), .v-text-field, .v-field, .v-select, .v-autocomplete, .v-combobox';

/**
 * キーの処理対象になる定義を求める。修飾キー (Ctrl / Alt / Meta / Shift) 付きと IME 変換中は対象外
 * @param event キーイベントの項目
 * @param kind 再生種別
 * @param definitions 定義一覧 (省略時は KEYBOARD_SHORTCUT_DEFINITIONS)
 * @return KeyboardShortcutDefinition | null
 */
export function resolveKeyboardShortcut(
    event: KeyboardShortcutEventLike,
    kind: KeyboardShortcutKind,
    definitions: readonly KeyboardShortcutDefinition[] = KEYBOARD_SHORTCUT_DEFINITIONS,
): KeyboardShortcutDefinition | null {
    if (event.ctrlKey === true || event.altKey === true || event.metaKey === true || event.shiftKey === true) return null;
    if (event.isComposing === true || event.keyCode === 229) return null;
    return definitions.find(definition => definition.code === event.code && (definition.target === 'both' || definition.target === kind)) ?? null;
}

/**
 * 入力を受け付ける要素にフォーカスがあるか
 * @param target キーイベントの target
 * @return boolean
 */
export function isEditableKeyboardTarget(target: KeyboardTargetLike | null | undefined): boolean {
    if (target === null || typeof target === 'undefined') return false;
    const tag = (target.tagName ?? '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable === true) return true;
    return typeof target.closest === 'function' && target.closest(EDITABLE_TARGET_SELECTOR) !== null;
}

/** 操作名ごとの処理。VideoContainer が映像・PiP・字幕などの既存処理へ結び付ける */
export type KeyboardShortcutHandlers = Partial<Record<KeyboardShortcutAction, () => void>>;

export interface KeyboardShortcutControllerOptions {
    kind: KeyboardShortcutKind;
    /** 端末設定 (キーボードショートカットを使う) が有効か。毎回問い合わせる */
    isEnabled: () => boolean;
    handlers: KeyboardShortcutHandlers;
    /** 定義一覧 (省略時は KEYBOARD_SHORTCUT_DEFINITIONS)。テストで差し替える */
    definitions?: readonly KeyboardShortcutDefinition[];
}

export default class KeyboardShortcutController {
    private readonly options: KeyboardShortcutControllerOptions;
    private readonly attached: Document[] = [];
    private pictureInPictureDocument: Document | null = null;
    private readonly listener = (event: KeyboardEvent): void => {
        this.handleKeydown(event);
    };

    /**
     * @param options 生成オプション
     */
    constructor(options: KeyboardShortcutControllerOptions) {
        this.options = options;
    }

    /**
     * document に capture の keydown listener を付ける。同じ document には 1 回だけ付く
     * @param doc 対象の document
     */
    public attach(doc: Document): void {
        if (this.attached.includes(doc)) return;
        doc.addEventListener('keydown', this.listener, true);
        this.attached.push(doc);
    }

    /**
     * document から listener を外す。付いていなければ何もしない
     * @param doc 対象の document
     */
    public detach(doc: Document): void {
        const index = this.attached.indexOf(doc);
        if (index < 0) return;
        doc.removeEventListener('keydown', this.listener, true);
        this.attached.splice(index, 1);
    }

    /**
     * Document PiP 窓の document へ listener を付け替える。null なら外すだけ
     * @param doc PiP 窓の document。閉じたときは null
     */
    public attachPictureInPictureDocument(doc: Document | null): void {
        if (this.pictureInPictureDocument !== null) this.detach(this.pictureInPictureDocument);
        this.pictureInPictureDocument = doc;
        if (doc !== null) this.attach(doc);
    }

    /** 付けたすべての listener を外す。何度呼んでも安全 */
    public dispose(): void {
        for (const doc of [...this.attached]) this.detach(doc);
        this.pictureInPictureDocument = null;
    }

    /**
     * 付けている document の数 (テスト・診断用)
     * @return number
     */
    public attachedCount(): number {
        return this.attached.length;
    }

    /**
     * キーイベントを処理する。処理したキーは既定動作と伝播を止める
     * @param event キーイベント
     * @return 処理したら true (既存の処理へ渡さない)
     */
    public handleKeydown(event: KeyboardEvent): boolean {
        if (this.options.isEnabled() !== true) return false;

        const target = event.target as KeyboardTargetLike | null;
        if (isEditableKeyboardTarget(target)) return false;

        const definition = resolveKeyboardShortcut(event, this.options.kind, this.options.definitions ?? KEYBOARD_SHORTCUT_DEFINITIONS);
        if (definition === null) return false;

        const handler = this.options.handlers[definition.action];
        if (handler === undefined) return false;

        event.preventDefault();
        event.stopPropagation();
        // 押しっぱなしで連打しない操作は、繰り返しの keydown を捨てる (止めるだけ)
        if (event.repeat === true && definition.repeatable !== true) return true;
        try {
            handler();
        } catch (error) {
            console.error(`キーボードショートカットの処理に失敗しました (${definition.action})`, error);
        }
        return true;
    }
}
