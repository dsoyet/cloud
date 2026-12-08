import { DirectoryError, queuedList } from '../backend';
import { id, isFolder, type PageData } from '../model';

export const capabilities = ['ping', 'status', 'resource.list'] as const;
type Method = (typeof capabilities)[number];

export class PrgError extends Error {
  readonly uri: string;

  constructor(uri: string) {
    super(uri);
    this.uri = uri;
  }
}

const invalid = () => new PrgError('wamp.error.invalid_argument');

export function createHandlers(version: string) {
  let login: { state: string; expires: number } | undefined;
  let probe: Promise<string> | undefined;

  async function read(
    folder: string,
    offset: number,
    limit: number,
    signal: AbortSignal,
  ): Promise<PageData> {
    try {
      const page = await queuedList(folder, offset, limit, fetch, signal);
      login = { state: 'authenticated', expires: Date.now() + 30_000 };
      return page;
    } catch (error) {
      if (!signal.aborted) {
        login = {
          state:
            error instanceof DirectoryError && error.status === 401
              ? 'not_authenticated'
              : 'unknown',
          expires: Date.now() + 30_000,
        };
      }
      throw new PrgError(
        error instanceof DirectoryError && error.status === 429
          ? 'prg.error.rate_limited'
          : 'prg.error.provider_operation_failed',
      );
    }
  }

  async function status(signal: AbortSignal) {
    if (login && login.expires > Date.now()) return login.state;
    probe ??= read('0', 0, 1, signal)
      .then(
        () => 'authenticated',
        () => login?.state ?? 'unknown',
      )
      .finally(() => {
        probe = undefined;
      });
    return probe;
  }

  return async (
    method: Method,
    args: unknown[],
    kwargs: Record<string, unknown>,
    signal: AbortSignal,
  ) => {
    if (args.length !== 0) throw invalid();
    if (method !== 'resource.list') {
      if (Object.keys(kwargs).length) throw invalid();
      if (method === 'ping') return { ok: true };
      return {
        online: true,
        login_state: await status(signal),
        version,
        capabilities,
      };
    }
    const {
      resource_id: resource = 'folder:0',
      offset = 0,
      limit = 50,
    } = kwargs;
    if (
      Object.keys(kwargs).some(
        (key) => !['resource_id', 'offset', 'limit'].includes(key),
      )
    )
      throw invalid();
    const folder =
      typeof resource === 'string' && resource.startsWith('folder:')
        ? id(resource.slice(7))
        : undefined;
    if (
      !folder ||
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 1_000_000 ||
      typeof limit !== 'number' ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw invalid();
    const page = await read(folder, offset, limit, signal);
    return {
      offset,
      limit,
      total: page.count,
      next_offset:
        page.data.length && offset + page.data.length < page.count
          ? offset + page.data.length
          : null,
      resources: page.data.map((item) => {
        const folder = isFolder(item);
        return {
          resource_id: folder ? 'folder:' + item.cid : 'file:' + item.fid,
          name: item.n,
          type: folder ? 'folder' : 'file',
          size: folder ? null : (item.size ?? null),
          modified_at: item.modifiedAt ?? null,
        };
      }),
    };
  };
}
