import { onCleanup, onMount } from 'solid-js';

export default function OfficialPlayer(props: {
  url: string;
  onClose: () => void;
}) {
  let dialog!: HTMLDialogElement;
  let frameKeys: AbortController | undefined;

  onMount(() => dialog.showModal());
  onCleanup(() => {
    frameKeys?.abort();
    if (dialog.open) dialog.close();
  });

  return (
    <dialog
      ref={(element) => {
        dialog = element;
      }}
      class="official-player"
      aria-label="115 官方播放器"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <div class="official-player-content">
        <div class="official-player-bar">
          <button type="button" class="explorer-action" onClick={props.onClose}>
            关闭播放器
          </button>
        </div>
        <iframe
          src={props.url}
          title="115 视频播放"
          allow="autoplay; fullscreen; picture-in-picture"
          onLoad={(event) => {
            frameKeys?.abort();
            const page = event.currentTarget.contentDocument;
            if (!page) return;
            frameKeys = new AbortController();
            page.addEventListener(
              'keydown',
              (key) => {
                const target = key.target as Element | null;
                if (
                  key.key === 'Escape' &&
                  !key.defaultPrevented &&
                  !page.fullscreenElement &&
                  !target?.closest?.(
                    'input, textarea, select, [contenteditable]',
                  )
                ) {
                  key.preventDefault();
                  props.onClose();
                }
              },
              { signal: frameKeys.signal },
            );
          }}
        />
      </div>
    </dialog>
  );
}
