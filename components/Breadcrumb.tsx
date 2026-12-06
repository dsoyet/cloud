import { For } from 'solid-js';
import { reqCount } from '../lib/api';

export default function Breadcrumb(props: {
  path: { name: string; cid: string }[];
  navigate: (cid: string) => void;
  onRootClick: () => void;
  cols: number;
  setCols: (n: number) => void;
}) {
  return (
    <div style="display:flex;align-items:center;padding:6px 16px;font-size:12px;color:#666;flex-shrink:0;background:#fff;border-bottom:1px solid #e0e0e0;gap:8px">
      <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
        <For each={props.path}>
          {(p, i) => (
            <span>
              {i() > 0 && <span style="margin:0 4px;color:#ccc">/</span>}
              <button
                type="button"
                onClick={() => {
                  if (i() === 0) props.onRootClick();
                  else props.navigate(p.cid);
                }}
                style={
                  i() === props.path.length - 1
                    ? 'color:#3b82f6;font-weight:600;cursor:default'
                    : 'cursor:pointer;color:#666'
                }
              >
                {p.name}
              </button>
            </span>
          )}
        </For>
      </div>
      <span
        style="font-size:11px;color:#999;white-space:nowrap"
        title="页面刷新后归零"
      >
        📡 {reqCount()}
      </span>
      <button
        onClick={() => props.setCols(Math.max(2, props.cols - 1))}
        style="border:1px solid #ddd;border-radius:4px;background:#fff;cursor:pointer;width:24px;height:24px;font-size:12px;line-height:1;padding:0"
      >
        −
      </button>
      <input
        type="range"
        aria-label="缩略图列数"
        min="2"
        max="10"
        value={props.cols}
        onInput={(e) => props.setCols(Number(e.target.value))}
        style="width:60px;accent-color:#3b82f6"
      />
      <button
        onClick={() => props.setCols(Math.min(10, props.cols + 1))}
        style="border:1px solid #ddd;border-radius:4px;background:#fff;cursor:pointer;width:24px;height:24px;font-size:12px;line-height:1;padding:0"
      >
        +
      </button>
      <span style="font-size:11px;color:#999;white-space:nowrap">
        {props.cols}列
      </span>
    </div>
  );
}
