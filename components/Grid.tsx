import { For } from 'solid-js';
import { PAGE_SIZE, type FileItem } from '../lib/model';
import FileCard from './FileCard';

export default function Grid(props: {
  files: FileItem[];
  coverFor: (file: FileItem) => string | undefined;
  cols: number;
  onFolderClick: (cid: string) => void;
  onPageChange: (offset: number) => void;
  onPlay: (file: FileItem) => void;
  offset: number;
  total: number;
}) {
  const totalPages = () => Math.ceil(props.total / PAGE_SIZE);
  const currentPage = () => Math.floor(props.offset / PAGE_SIZE) + 1;

  return (
    <div>
      <div
        data-explorer-grid
        style={
          {
            display: 'grid',
            'grid-template-columns': `repeat(${props.cols}, 1fr)`,
            gap: '8px',
          } as Record<string, string>
        }
      >
        <For each={props.files}>
          {(file) => (
            <FileCard
              file={file}
              image={props.coverFor(file)}
              onFolderClick={props.onFolderClick}
              onPlay={props.onPlay}
            />
          )}
        </For>
      </div>
      {totalPages() > 1 && (
        <div class="explorer-pagination">
          <button
            disabled={currentPage() <= 1}
            onClick={() => props.onPageChange((currentPage() - 2) * PAGE_SIZE)}
            class="explorer-action"
          >
            ← 上一页
          </button>
          <span>
            {currentPage()} / {totalPages()}（共{props.total}个）
          </span>
          <button
            disabled={currentPage() >= totalPages()}
            onClick={() => props.onPageChange(currentPage() * PAGE_SIZE)}
            class="explorer-action"
          >
            下一页 →
          </button>
        </div>
      )}
    </div>
  );
}
