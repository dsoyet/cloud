import { createResource, createSignal, For, onMount, Show } from 'solid-js';
import { loadFolders, type TreeNode } from '../lib/tree';

import type { PageData } from '../lib/model';
type List = (cid: string) => Promise<PageData>;
async function folders(cid: string, local?: List, fresh = false) {
  if (!local || /^\d+$/.test(cid)) return loadFolders(cid, fresh);
  return (await local(cid)).data.flatMap((f) =>
    f.cid ? [{ cid: f.cid, name: f.n }] : [],
  );
}
function TreeNodeView(props: {
  node: TreeNode;
  local?: List;
  depth: number;
  onClick: (cid: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [children, { refetch }] = createResource(
    () => open() && (!!props.local || props.depth < 2) && props.node.cid,
    (cid) => folders(cid, props.local),
  );
  return (
    <div>
      <div
        class="explorer-tree-row flex items-center gap-1 rounded px-2 py-1"
        style={{
          'padding-left': 8 + props.depth * 16 + 'px',
          'font-size': '13px',
        }}
      >
        <Show when={!!props.local || props.depth < 2}>
          <button
            type="button"
            aria-label={'展开 ' + props.node.name}
            aria-expanded={open()}
            onClick={() => setOpen(!open())}
          >
            {open() ? '▼' : '▶'}
          </button>
        </Show>
        <button
          type="button"
          class="min-w-0 truncate"
          onClick={() => props.onClick(props.node.cid)}
        >
          📁 {props.node.name}
        </button>
      </div>
      <Show when={open()}>
        <Show
          when={!children.error}
          fallback={
            <button
              onClick={() =>
                props.local && props.node.cid.startsWith('local:')
                  ? props.onClick(props.node.cid)
                  : void refetch()
              }
            >
              {props.node.cid.startsWith('local:') ? '打开并检查权限' : '重试'}
            </button>
          }
        >
          <Show
            when={!children.loading}
            fallback={<p class="px-2">正在加载…</p>}
          >
            <For each={children()} fallback={<p class="px-2">无子目录</p>}>
              {(child) => (
                <TreeNodeView
                  local={props.local}
                  node={child}
                  depth={props.depth + 1}
                  onClick={props.onClick}
                />
              )}
            </For>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

export default function TreePanel(props: {
  local?: List;
  onNavigate: (cid: string) => void;
  onClose: () => void;
}) {
  const [tree, { refetch }] = createResource<TreeNode[], boolean, boolean>(
    () => true,
    (_, info) =>
      folders(props.local ? '/' : '0', props.local, info.refetching === true),
  );
  let panel: HTMLDivElement | undefined;
  onMount(() => panel?.focus());

  return (
    <div
      ref={(el) => {
        panel = el;
      }}
      tabIndex={-1}
      role="dialog"
      aria-label="目录树"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          props.onClose();
        }
      }}
      class="explorer-tree fixed left-4 z-1000 flex w-[280px] flex-col overflow-hidden rounded-lg shadow-lg"
    >
      <div class="explorer-tree-heading flex items-center justify-between px-3 py-2">
        <span>📂 目录</span>
        <button
          class="explorer-action"
          type="button"
          onClick={() => void refetch(true)}
        >
          刷新目录树
        </button>
        <button class="explorer-action" type="button" onClick={props.onClose}>
          关闭
        </button>
      </div>
      <div class="overflow-auto p-2">
        <button
          class="explorer-action"
          onClick={() => props.onNavigate(props.local ? '/' : '0')}
        >
          根目录
        </button>
        <Show
          when={!tree.error}
          fallback={<p role="alert">读取目录失败，请重试。</p>}
        >
          <Show when={!tree.loading} fallback={<p>正在加载目录树…</p>}>
            <For each={tree()}>
              {(node) => (
                <TreeNodeView
                  local={props.local}
                  node={node}
                  depth={0}
                  onClick={props.onNavigate}
                />
              )}
            </For>
          </Show>
        </Show>
      </div>
    </div>
  );
}
