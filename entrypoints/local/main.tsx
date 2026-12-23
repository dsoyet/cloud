import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import Explorer from '../../components/Explorer';
import { connectHost } from '../../lib/embedded';
import 'virtual:uno.css';
import '../explorer.content/style.css';
import './style.css';

const [url, setUrl] = createSignal(location.href);
function start() {
  const dispose = render(
    () => <Explorer url={url} />,
    document.getElementById('app')!,
  );
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted) dispose();
  });
}
if (window === top) start();
else connectHost(setUrl, start);
