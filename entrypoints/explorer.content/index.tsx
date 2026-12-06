import { observe } from '@violentmonkey/dom';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import App from '../../components/App';
import { fileRoute } from '../../lib/model';
import 'virtual:uno.css';
import './style.css';

const instance = globalThis as typeof globalThis & {
  cloud115Unmount?: () => void;
};

export default defineContentScript({
  matches: ['https://115.com/storage/*'],
  allFrames: true,
  world: 'ISOLATED',
  runAt: 'document_idle',
  cssInjectionMode: 'ui',
  async main(ctx) {
    instance.cloud115Unmount?.();
    const [url, setUrl] = createSignal(location.href);
    const ui = await createShadowRootUi(ctx, {
      name: 'cloud115-explorer',
      position: 'inline',
      anchor: 'body',
      onMount(container) {
        return render(() => <App url={url} />, container);
      },
      onRemove(dispose) {
        dispose?.();
      },
    });
    if (ctx.isInvalid) return;
    let mounted = false;
    function sync() {
      const active = fileRoute(location.href);
      setUrl(location.href);
      if (active && (!mounted || !ui.shadowHost.isConnected)) {
        if (mounted) ui.remove();
        ui.mount();
        mounted = true;
      } else if (!active && mounted) {
        ui.remove();
        mounted = false;
      }
    }
    const unobserve = observe(document.documentElement, sync, {
      childList: true,
      subtree: true,
    });
    // Chromium's Navigation API fires before history.pushState commits the new URL.
    ctx.addEventListener(window, 'wxt:locationchange', () => {
      ctx.setTimeout(sync, 0);
    });
    ctx.addEventListener(window, 'popstate', sync);
    function dispose() {
      unobserve();
      if (mounted) ui.remove();
      if (instance.cloud115Unmount === dispose) delete instance.cloud115Unmount;
    }
    instance.cloud115Unmount = dispose;
    ctx.onInvalidated(dispose);
    sync();
  },
});
