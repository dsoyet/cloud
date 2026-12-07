import { createResource, createSignal } from 'solid-js';
import { getCoverUrl, isFolder, type FileItem } from '../lib/model';
import { cachedCover } from '../lib/api';

export default function FileCard(props: {
  file: FileItem;
  onFolderClick: (cid: string) => void;
  onPlay: (file: FileItem) => void;
}) {
  const f = props.file;
  const folder = isFolder(f);
  const cdnUrl = getCoverUrl(f);
  const [broken, fallback] = createSignal(false);
  const [cached] = createResource(cdnUrl || false, cachedCover);
  const coverSrc = () => (broken() ? cdnUrl : cached() || cdnUrl);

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
