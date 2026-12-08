import { API, directoryUrl, id, parsePage } from '../model.ts';

export const driveMethods = [
  'account.info',
  'storage.info',
  'file.search',
  'file.info',
  'directory.path',
  'directory.stats',
  'directory.create',
  'file.move',
  'file.copy',
  'file.rename',
  'file.trash',
  'file.star',
  'recycle.list',
  'recycle.restore',
  'label.list',
  'label.set',
  'offline.add',
  'offline.list',
  'offline.remove',
  'offline.quota',
  'share.list',
  'share.create',
  'share.cancel',
] as const;
type Method = (typeof driveMethods)[number];
type Data = Record<string, unknown>;
type Form = Record<string, string>;
const cloud = 'https://clouddownload.115.com';

export class PrgError extends Error {
  readonly uri: string;

  constructor(uri: string) {
    super(uri);
    this.uri = uri;
  }
}
export const invalid = () => new PrgError('wamp.error.invalid_argument');
const failed = () => new PrgError('prg.error.provider_operation_failed');
const uncertain = () => new PrgError('prg.error.outcome_unknown');

function obj(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Data)
    : {};
}

function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    throw invalid();
  return value;
}

function fileId(value: unknown, root = false) {
  const result = id(
    typeof value === 'string' ? value.replace(/^(file|folder):/, '') : value,
  );
  if (!result || (!root && result === '0')) throw invalid();
  return result;
}

function name(value: unknown) {
  const result = field(value, 255);
  if (
    /[<>"/\\]/.test(result) ||
    [...result].some((c) => c.charCodeAt(0) < 32) ||
    result === '.' ||
    result === '..'
  )
    throw invalid();
  return result;
}

function pick(data: Data, csv: string) {
  return Object.fromEntries(
    csv.split(' ').flatMap((key) => {
      const value = data[key];
      return typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.length <= 512)
        ? [[key, value]]
        : [];
    }),
  );
}

const metadata =
  'fid cid pid aid n s sha tp te file_id category_id parent_id file_name category_name file_size size sha1 user_ptime user_utime file_type is_directory star id name dtime del_id rid file_count folder_count count';
function details(reply: Data) {
  return {
    ...reply,
    ...obj(Array.isArray(reply.data) ? reply.data[0] : reply.data),
  };
}

function rows(reply: Data, keys: string, limit: number) {
  const data = obj(reply.data);
  const list = [
    reply.data,
    data.list,
    data.data,
    data.items,
    data.tasks,
    reply.tasks,
    reply.list,
  ].find(Array.isArray);
  const total = { ...reply, ...data };
  // An empty 115 recycle bin omits the array entirely and returns count = "0".
  if (!list && total.count !== 0 && total.count !== '0') throw failed();
  return {
    items: (list ?? [])
      .slice(0, limit)
      .map((row: unknown) => pick(obj(row), keys)),
    ...pick(total, 'count total page_count page'),
  };
}

function bounded(value: unknown, min: number, max: number) {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    throw invalid();
  return value;
}

function downloadLink(value: unknown) {
  const raw = field(value, 4096);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid();
  }
  if (url.protocol === 'magnet:') {
    if (
      !url.searchParams
        .getAll('xt')
        .some((xt) => /^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(xt))
    )
      throw invalid();
  } else if (
    !['https:', 'http:', 'ftp:', 'ed2k:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  )
    throw invalid();
  return raw;
}

async function checked(
  request: typeof fetch,
  url: URL,
  lifetime: AbortSignal,
  pause: () => Promise<unknown>,
  form?: Form,
) {
  const send = () =>
    request(url, {
      method: form ? 'POST' : 'GET',
      body: form ? new URLSearchParams(form) : undefined,
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.any([
        lifetime,
        AbortSignal.timeout(form ? 9000 : 5000),
      ]),
    });
  let response: Response;
  try {
    response = await send();
  } catch (error) {
    if (error instanceof PrgError) throw error;
    if (form) throw uncertain();
    if (lifetime.aborted) throw failed();
    try {
      response = await send();
    } catch (retry) {
      if (retry instanceof PrgError) throw retry;
      throw failed();
    }
  }
  if (response.status === 401 || response.status === 403)
    throw new PrgError('prg.error.not_authenticated');
  if (response.status === 429 || response.status === 503)
    throw new PrgError('prg.error.rate_limited');
  if (!response.ok) throw form ? uncertain() : failed();
  const data = obj(
    await response.json().catch(() => {
      throw form ? uncertain() : failed();
    }),
  );
  if (
    [911, 405, 429].includes(Number(data.errno ?? data.errcode ?? data.code))
  ) {
    await pause();
    throw new PrgError('prg.error.rate_limited');
  }
  if (!(data.state === true || data.state === 1 || data.success === true))
    throw failed();
  return data;
}

let tail: Promise<unknown> = Promise.resolve();
let queued = 0;

export async function driveOperation(
  method: Method,
  input: Data,
  signal: AbortSignal,
  request: typeof fetch,
  pause: () => Promise<unknown>,
) {
  const page = () => ({
    offset: String(bounded(input.offset ?? 0, 0, 10000)),
    limit: String(bounded(input.limit ?? 50, 1, 100)),
  });
  const read = (path: string | URL, args: Form = {}) => {
    const url = new URL(path, API);
    for (const [key, value] of Object.entries(args))
      url.searchParams.set(key, value);
    return checked(request, url, signal, pause);
  };
  const write = (path: string | URL, args: Form) =>
    checked(request, new URL(path, API), signal, pause, args);
  const folder = () => fileId(input.directory_id ?? '0', true);
  const item = () => fileId(input.id);
  const cloudRoute = (action: string) => new URL('/?ac=' + action, cloud);
  const folderPage = async (directory: string) => {
    const result = parsePage(await read(directoryUrl(directory, 0, 1)));
    if (directory !== '0' && result.path.at(-1)?.cid !== directory)
      throw invalid();
    return result;
  };

  switch (method) {
    case 'account.info': {
      // This is the signed-in account summary used by the 115 personal page.
      const account = details(
        await read(new URL('https://my.115.com/?ct=ajax&ac=nav')),
      );
      const summary = pick(account, 'user_id user_name vip expire forever');
      if (!('user_id' in summary)) throw failed();
      return summary;
    }
    case 'storage.info': {
      const data = details(await read('/files/index_info'));
      const space = obj(data.space_info);
      const fields: Data = pick(
        { ...data, ...space },
        'total used free total_size used_size available_size space_total space_used space_free',
      );
      for (const key of ['all_total', 'all_use', 'all_remain'])
        if (space[key]) fields[key] = pick(obj(space[key]), 'size size_format');
      return fields;
    }
    case 'file.search': {
      const args = page();
      if (Number(args.offset) + Number(args.limit) > 10000) throw invalid();
      return rows(
        await read('/files/search', {
          ...args,
          aid: '1',
          cid: folder(),
          search_value: field(input.query, 255),
        }),
        metadata,
        Number(args.limit),
      );
    }
    case 'file.info':
      return pick(
        details(await read('/files/get_info', { file_id: item() })),
        metadata,
      );
    case 'directory.path': {
      const directory = fileId(input.id, true);
      return {
        directory_id: directory,
        path: (await folderPage(directory)).path,
      };
    }
    case 'directory.stats':
      return pick(
        details(await read('/category/get', { cid: item(), aid: '1' })),
        metadata + ' file_num folder_num size_byte',
      );
    case 'recycle.list':
      return rows(
        await read('/rb', { ...page(), aid: '7' }),
        metadata,
        Number(page().limit),
      );
    case 'label.list':
      return rows(
        await read('/label/list', page()),
        'id name color count create_time update_time',
        Number(page().limit),
      );
    case 'share.list':
      return rows(
        await read('/share/slist', page()),
        'share_code share_title share_state create_time share_duration file_count',
        Number(page().limit),
      );
    case 'offline.list':
      return rows(
        await read(cloudRoute('task_lists'), {
          page: String(bounded(input.page ?? 1, 1, 1000)),
        }),
        'info_hash name status percent size file_id add_time last_update',
        100,
      );
    case 'offline.quota':
      return pick(
        details(await read(cloudRoute('get_quota_info'))),
        'quota used free remain total used_count total_count remain_count',
      );
  }

  if (queued >= 8) throw new PrgError('prg.error.resource_limit');
  queued++;
  const operation = tail
    .then(async () => {
      signal.throwIfAborted();
      let reply: Data;
      switch (method) {
        case 'directory.create': {
          const parent = folder();
          const label = name(input.name);
          await folderPage(parent);
          reply = await write('/files/add', { pid: parent, cname: label });
          break;
        }
        case 'file.move':
        case 'file.copy': {
          const dest = folder();
          const entry = item();
          if (entry === dest) throw invalid();
          await folderPage(dest);
          const args: Form = { fid: entry, pid: dest };
          if (method === 'file.move')
            args.conflict_policy = JSON.stringify({
              [entry]: { action: 'keep_both' },
            });
          reply = await write(
            method === 'file.move' ? '/files/move' : '/files/copy',
            args,
          );
          break;
        }
        case 'file.rename':
          reply = await write('/files/batch_rename', {
            ['files_new_name[' + item() + ']']: name(input.name),
          });
          break;
        case 'file.trash':
          reply = await write('/rb/delete', { fid: item() });
          break;
        case 'file.star':
          if (typeof input.starred !== 'boolean') throw invalid();
          reply = await write('/files/star', {
            file_id: item(),
            star: input.starred ? '1' : '0',
          });
          break;
        case 'recycle.restore':
          reply = await write('/rb/revert', { 'rid[0]': item() });
          break;
        case 'label.set': {
          const labels = input.labels;
          if (
            !Array.isArray(labels) ||
            labels.length > 20 ||
            !['add', 'remove', 'reset'].includes(String(input.action))
          )
            throw invalid();
          reply = await write('/files/batch_label', {
            file_ids: item(),
            action: String(input.action),
            file_label: labels.map((label) => fileId(label)).join(','),
          });
          break;
        }
        case 'offline.add': {
          const url = downloadLink(input.url);
          const args: Form = { url };
          if (input.directory_id !== undefined) {
            const dest = folder();
            await folderPage(dest);
            args.wp_path_id = dest;
          }
          reply = await write(
            new URL('/lixianssp/?ac=add_task_url', cloud),
            args,
          );
          break;
        }
        case 'offline.remove': {
          const hash = field(input.id, 40);
          if (!/^[a-f0-9]{40}$/i.test(hash)) throw invalid();
          reply = await write(cloudRoute('task_del'), {
            'hash[0]': hash,
            flag: '0',
          });
          break;
        }
        case 'share.create':
          reply = await write('/share/send', {
            file_ids: item(),
            ignore_warn: '1',
          });
          break;
        case 'share.cancel': {
          const code = field(input.id, 32);
          if (!/^[a-z0-9]+$/i.test(code)) throw invalid();
          reply = await write('/share/updateshare', {
            share_code: code,
            action: 'cancel',
          });
          break;
        }
      }
      return {
        ok: true,
        ...pick(details(reply), 'cid file_id info_hash share_code'),
      };
    })
    .finally(() => {
      queued--;
    });
  tail = operation.catch(() => {});
  return operation;
}
