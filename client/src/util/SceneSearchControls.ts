import type { VideoSceneSearch } from '../../../api';
import Util from '@/util/Util';

export interface DPlayerSceneSearchHost {
    container: HTMLElement;
    template?: { playedBarWrap?: HTMLElement };
}

/** Return the sprite frame for a position on the recording's full timeline. */
export function getSceneFrameIndex(position: number, sceneSearch: VideoSceneSearch): number {
    if (sceneSearch.frameCount <= 0 || sceneSearch.intervalSeconds <= 0) return 0;
    return Math.max(0, Math.min(sceneSearch.frameCount - 1, Math.floor(Math.max(0, position) / sceneSearch.intervalSeconds)));
}

export function formatSceneTimestamp(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remaining = total % 60;
    return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remaining).padStart(2, '0')}`
        : `${minutes}:${String(remaining).padStart(2, '0')}`;
}

/** Add scene preview and jump controls to a DPlayer instance; return a complete teardown. */
export function attachDPlayerSceneSearchControls(
    player: DPlayerSceneSearchHost,
    sceneSearch: VideoSceneSearch | null,
    getDuration: () => number,
    seek: (position: number) => void,
): (() => void) | null {
    const root = player.container;
    const bar = player.template?.playedBarWrap;
    if (
        sceneSearch === null ||
        typeof sceneSearch.tileUrl !== 'string' ||
        sceneSearch.tileUrl.length === 0 ||
        !Number.isSafeInteger(sceneSearch.frameCount) ||
        sceneSearch.frameCount <= 0 ||
        !Number.isSafeInteger(sceneSearch.columns) ||
        sceneSearch.columns <= 0 ||
        !Number.isSafeInteger(sceneSearch.rows) ||
        sceneSearch.rows <= 0 ||
        !Number.isFinite(sceneSearch.intervalSeconds) ||
        sceneSearch.intervalSeconds <= 0 ||
        root === undefined ||
        bar === undefined
    ) return null;

    const tileUrl = `${window.location.origin}${Util.getSubDirectory()}${sceneSearch.tileUrl}`;
    const preview = document.createElement('div');
    preview.className = 'dplayer-scene-preview';
    Object.assign(preview.style, {
        position: 'absolute',
        display: 'none',
        width: '160px',
        height: '90px',
        zIndex: '30',
        pointerEvents: 'none',
        border: '1px solid #fff',
        backgroundColor: '#111',
        backgroundRepeat: 'no-repeat',
        boxShadow: '0 2px 8px #0009',
    });

    const toggle = document.createElement('button');
    toggle.className = 'dplayer-scene-toggle';
    toggle.type = 'button';
    toggle.textContent = 'シーン一覧';
    toggle.setAttribute('aria-label', 'シーン一覧を開く');
    toggle.setAttribute('aria-expanded', 'false');
    Object.assign(toggle.style, {
        position: 'absolute',
        zIndex: '32',
        top: '8px',
        right: '8px',
        padding: '6px 10px',
        color: 'white',
        background: '#111b',
        border: '1px solid #fff8',
        borderRadius: '4px',
        cursor: 'pointer',
    });

    const list = document.createElement('div');
    list.className = 'dplayer-scene-list';
    Object.assign(list.style, {
        position: 'absolute',
        zIndex: '31',
        top: '44px',
        right: '8px',
        width: 'min(320px, calc(100% - 16px))',
        maxHeight: 'min(60vh, calc(100% - 56px))',
        overflowY: 'auto',
        display: 'none',
        padding: '8px',
        color: 'white',
        background: '#171717ee',
        borderRadius: '4px',
    });
    list.setAttribute('aria-label', 'シーン一覧');

    const validScenes = sceneSearch.timestamps
        .map((timestamp, index) => ({ timestamp, index }))
        .filter(({ timestamp }) => Number.isFinite(timestamp) && timestamp >= 0);
    if (validScenes.length === 0) return null;

    for (const { timestamp, index } of validScenes) {
        const item = document.createElement('button');
        item.type = 'button';
        item.textContent = `${formatSceneTimestamp(timestamp)} から`;
        item.setAttribute('aria-label', `${formatSceneTimestamp(timestamp)} から再生`);
        Object.assign(item.style, {
            display: 'block',
            width: '100%',
            padding: '8px',
            marginBottom: '4px',
            textAlign: 'left',
            color: 'white',
            background: '#333',
            border: '0',
            borderRadius: '3px',
            cursor: 'pointer',
        });
        const column = index % sceneSearch.columns;
        const row = Math.floor(index / sceneSearch.columns);
        item.style.backgroundImage = `linear-gradient(90deg, #0009, #0009), url("${tileUrl}")`;
        item.style.backgroundSize = `100% 100%, ${sceneSearch.columns * 80}px ${sceneSearch.rows * 45}px`;
        item.style.backgroundPosition = `0 0, -${column * 80}px -${row * 45}px`;
        item.addEventListener('click', () => {
            seek(timestamp);
            list.style.display = 'none';
            toggle.setAttribute('aria-expanded', 'false');
        });
        list.appendChild(item);
    }

    const statusButton = root.closest('.video-wrap')?.parentElement?.querySelector<HTMLElement>('.playback-status-toggle') ?? null;
    const updateTogglePosition = (): void => {
        let top = 8;
        if (statusButton !== null && statusButton.getClientRects().length > 0) {
            const rootRect = root.getBoundingClientRect();
            const statusRect = statusButton.getBoundingClientRect();
            const toggleWidth = toggle.getBoundingClientRect().width;
            const toggleLeft = root.clientWidth - 8 - toggleWidth;
            const statusLeft = statusRect.left - rootRect.left;
            const statusRight = statusRect.right - rootRect.left;
            if (toggleLeft < statusRight + 8 && toggleLeft + toggleWidth > statusLeft - 8) {
                top = Math.max(8, statusRect.bottom - rootRect.top + 8);
            }
        }
        toggle.style.top = `${top}px`;
        list.style.top = `${top + toggle.getBoundingClientRect().height + 8}px`;
    };

    toggle.addEventListener('click', () => {
        const opening = list.style.display === 'none';
        list.style.display = opening ? 'block' : 'none';
        toggle.setAttribute('aria-expanded', String(opening));
    });

    root.append(preview, toggle, list);
    updateTogglePosition();

    const onPointerMove = (event: PointerEvent): void => {
        const duration = getDuration();
        const rect = bar.getBoundingClientRect();
        if (!Number.isFinite(duration) || duration <= 0 || rect.width <= 0) {
            preview.style.display = 'none';
            return;
        }
        const progress = Math.max(0, Math.min(0.999999, (event.clientX - rect.left) / rect.width));
        const index = getSceneFrameIndex(progress * duration, sceneSearch);
        const column = index % sceneSearch.columns;
        const row = Math.floor(index / sceneSearch.columns);
        const rootRect = root.getBoundingClientRect();
        Object.assign(preview.style, {
            display: 'block',
            left: `${Math.max(4, Math.min(root.clientWidth - 164, event.clientX - rootRect.left - 80))}px`,
            top: `${Math.max(4, rect.top - rootRect.top - 98)}px`,
            backgroundImage: `url("${tileUrl}")`,
            backgroundSize: `${sceneSearch.columns * 160}px ${sceneSearch.rows * 90}px`,
            backgroundPosition: `-${column * 160}px -${row * 90}px`,
        });
    };
    const hidePreview = (): void => { preview.style.display = 'none'; };
    bar.addEventListener('pointermove', onPointerMove);
    bar.addEventListener('pointerleave', hidePreview);
    window.addEventListener('resize', updateTogglePosition);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(updateTogglePosition);
        resizeObserver.observe(root);
        if (statusButton !== null) resizeObserver.observe(statusButton);
    }

    return () => {
        bar.removeEventListener('pointermove', onPointerMove);
        bar.removeEventListener('pointerleave', hidePreview);
        window.removeEventListener('resize', updateTogglePosition);
        resizeObserver?.disconnect();
        preview.remove();
        toggle.remove();
        list.remove();
    };
}
