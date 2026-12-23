import { createSignal, For, onCleanup, Show } from 'solid-js';
import { localImage } from './FileCard';
import type { FileItem } from '../lib/model';

export default function Fullscreen(props: {
  files: FileItem[];
  coverFor: (file: FileItem) => string | undefined;
  onToggle: (value: boolean) => void;
  keyboardDisabled: boolean;
}) {
  const [active, setActive] = createSignal(false);
  const [fsCols, setFsCols] = createSignal(5);
  let overlay: HTMLDivElement | undefined;
  let native = false;
  const ownsFullscreen = (node: HTMLDivElement | undefined) =>
    Boolean(
      node && (node.getRootNode() as ShadowRoot).fullscreenElement === node,
    );

  function enter() {
    setFsCols(Math.max(3, Math.round(window.innerWidth / 350)));
    setActive(true);
    props.onToggle(true);
    const ownOverlay = overlay;
    void ownOverlay
      ?.requestFullscreen?.()
      .then(() => {
        native = active();
        if (!native && ownsFullscreen(ownOverlay))
          void document.exitFullscreen().catch(() => {});
      })
      .catch(() => {});
  }
  function exit() {
    if (!active()) return;
    const ownOverlay = overlay;
    if (ownsFullscreen(ownOverlay))
      void document.exitFullscreen().catch(() => {});
    setActive(false);
    props.onToggle(false);
    native = false;
  }
  function key(e: KeyboardEvent) {
    const target = e.composedPath()[0];
    if (
      props.keyboardDisabled ||
      e.defaultPrevented ||
      e.repeat ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.isComposing ||
      (target instanceof Element &&
        target.closest('input,textarea,select,[contenteditable]'))
    )
      return;
    if (e.key.toLowerCase() === 'f') {
      if (active()) exit();
      else if (!document.fullscreenElement) enter();
      else return;
    } else if (e.key === 'Escape' && active()) exit();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function changed() {
    // Fullscreen in a shadow tree is retargeted to the host in document.fullscreenElement.
    if (native && !ownsFullscreen(overlay)) exit();
  }
  document.addEventListener('keydown', key, true);
  document.addEventListener('fullscreenchange', changed);
  onCleanup(() => {
    document.removeEventListener('keydown', key, true);
    document.removeEventListener('fullscreenchange', changed);
    exit();
  });

  return (
    <Show when={active()}>
      <div
        ref={(el) => {
          overlay = el;
        }}
        data-explorer-gallery
        role="dialog"
        aria-label="全屏缩略图"
        style="position:fixed;inset:0;z-index:99999;background:#111;overflow-y:auto;padding:6px"
      >
        <button class="explorer-action" onClick={exit}>
          退出全屏
        </button>
        <div
          style={{
            display: 'grid',
            'grid-template-columns': 'repeat(' + fsCols() + ', 1fr)',
            gap: '3px',
          }}
        >
          <For each={props.files.filter((file) => file.iv === 1)}>
            {(file) => {
              const local = localImage(file);
              return (
                <div ref={local.ref} style="aspect-ratio:16/9">
                  <Show when={local.src() ?? props.coverFor(file)} keyed>
                    {(image) => (
                      <img
                        src={image}
                        alt={file.n}
                        loading="lazy"
                        style="width:100%;aspect-ratio:16/9;object-fit:cover"
                      />
                    )}
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </div>
    </Show>
  );
}
