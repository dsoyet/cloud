import { For } from 'solid-js';

export default function Breadcrumb(props: {
  path: { name: string; cid: string }[];
  navigate: (cid: string) => void;
  onRootClick: () => void;
  treeOpen: boolean;
  unified: boolean;
}) {
  return (
    <nav class="explorer-breadcrumb" aria-label="文件夹路径">
      <ol>
        <For each={props.path}>
          {(part, index) => (
            <li>
              {index() > 0 && <span aria-hidden="true">/</span>}
              <button
                type="button"
                title={
                  index() === 0 && !props.unified ? '打开目录树' : part.name
                }
                aria-haspopup={
                  index() === 0 && !props.unified ? 'dialog' : undefined
                }
                aria-expanded={
                  index() === 0 && !props.unified ? props.treeOpen : undefined
                }
                aria-current={
                  index() === props.path.length - 1 ? 'location' : undefined
                }
                onClick={() =>
                  index() === 0 ? props.onRootClick() : props.navigate(part.cid)
                }
              >
                {part.name}
              </button>
            </li>
          )}
        </For>
      </ol>
    </nav>
  );
}
