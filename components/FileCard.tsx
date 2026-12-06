import { createResource, createSignal } from 'solid-js';
import { getCoverUrl, isFolder, type FileItem } from '../lib/model';
import { cachedCover } from '../lib/api';

export default function FileCard(props: {
  file: FileItem;
  onFolderClick: (cid: string) => void;
  onPlay: (pc: string) => void;
}) {
  const f = props.file;
  const folder = isFolder(f);
  const cdnUrl = getCoverUrl(f);
  const [broken, fallback] = createSignal(false);
  const [cached] = createResource(cdnUrl || false, cachedCover);
  const coverSrc = () => (broken() ? cdnUrl : cached() || cdnUrl);

  const handleClick = () => {
    if (folder && f.cid) props.onFolderClick(f.cid);
    else if (!folder) props.onPlay(f.pc ?? '');
  };

  return (
    <button
      type="button"
      class="explorer-card"
      title={f.n}
      onClick={handleClick}
      style={{
        background: '#fff',
        'border-radius': '8px',
        overflow: 'hidden',
        cursor: folder ? 'pointer' : 'default',
        transition: 'box-shadow .15s',
      }}
    >
      {/* 缩略图 */}
      <div style="aspect-ratio:16/9;overflow:hidden;background:#e8eaed;display:flex;align-items:center;justify-content:center">
        {coverSrc() ? (
          <img
            src={coverSrc()}
            alt={f.n}
            style="width:100%;height:100%;object-fit:cover"
            loading="lazy"
            onError={() => fallback(true)}
          />
        ) : folder ? (
          <div style="font-size:48px">📁</div>
        ) : (
          <div style="font-size:48px">🎬</div>
        )}
      </div>
      {/* 文件名 */}
      <div style="padding:4px 8px 6px">
        <div
          style={{
            'font-size': '11px',
            color: '#333',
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
