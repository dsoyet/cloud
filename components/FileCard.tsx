import { Show } from 'solid-js';
import { isFolder, type FileItem } from '../lib/model';

export default function FileCard(props: {
  file: FileItem;
  image?: string;
  onFolderClick: (cid: string) => void;
  onPlay: (file: FileItem) => void;
}) {
  const f = props.file;
  const folder = isFolder(f);

  const handleClick = () => {
    if (folder && f.cid) props.onFolderClick(f.cid);
    else if (!folder) props.onPlay(f);
  };

  return (
    <button
      type="button"
      class="explorer-card"
      title={f.n}
      onClick={handleClick}
    >
      {/* 缩略图 */}
      <div class="explorer-thumbnail">
        <Show
          when={props.image}
          keyed
          fallback={<div style="font-size:48px">{folder ? '📁' : '🎬'}</div>}
        >
          {(image) => (
            <img
              src={image}
              alt={f.n}
              style="width:100%;height:100%;object-fit:cover"
              loading="lazy"
            />
          )}
        </Show>
      </div>
      {/* 文件名 */}
      <div style="padding:4px 8px 6px">
        <div
          style={{
            'font-size': '11px',
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            'white-space': 'nowrap',
          }}
        >
          {f.n}
        </div>
      </div>
    </button>
  );
}
