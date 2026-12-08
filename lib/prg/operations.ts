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
  'text.write',
  'text.read',
  'text.update',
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
const tooLarge = () => new PrgError('prg.error.text_too_large');
const conflict = () => new PrgError('prg.error.file_conflict');
const notText = () => new PrgError('prg.error.invalid_utf8');
const maxTextBytes = 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function textBytes(value: unknown) {
  if (typeof value !== 'string') throw invalid();
  if (value.length > Math.ceil(maxTextBytes / 3) * 4) throw tooLarge();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    utf8.decode(bytes);
  } catch {
    throw notText();
  }
  if (bytes.length > maxTextBytes) throw tooLarge();
  return bytes;
}

function encodeBytes(bytes: Uint8Array) {
  // Keep arguments under the engine limit and encode full base64 groups.
  const chunkSize = 24 * 1024;
  let encoded = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    encoded += btoa(
      String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)),
    );
  }
  return encoded;
}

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

function textFile(reply: Data) {
  const entry = details(reply);
  const fileId = id(entry.fid ?? entry.file_id);
  const directory = id(entry.cid ?? entry.parent_id);
  const size = id(entry.s ?? entry.file_size ?? entry.size);
  const filename = entry.n ?? entry.file_name;
  const pickcode = entry.pc ?? entry.pick_code;
  const sha1 = entry.sha ?? entry.sha1;
  if (
    !fileId ||
    fileId === '0' ||
    !directory ||
    typeof filename !== 'string' ||
    !size ||
    Number(entry.aid ?? entry.area_id) !== 1 ||
    typeof pickcode !== 'string' ||
    !/^[A-Za-z0-9]{1,64}$/.test(pickcode)
  )
    throw failed();
  return {
    file_id: fileId,
    directory,
    filename,
    size: Number(size),
    pickcode,
    sha1,
  };
}

async function downloadBytes(response: Response, size: number) {
  if (Number(response.headers.get('Content-Length')) > maxTextBytes)
    throw tooLarge();
  const reader = response.body?.getReader();
  if (!reader) throw failed();
  const bytes = new Uint8Array(size);
  let length = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      if (length + value.length > maxTextBytes) throw tooLarge();
      if (length + value.length > size) throw failed();
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (length !== size) throw failed();
  try {
    utf8.decode(bytes);
  } catch {
    throw notText();
  }
  return bytes;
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
  const info = async (file: string) => {
    const result = textFile(await read('/files/get_info', { file_id: file }));
    if (result.file_id !== file) throw failed();
    if (result.size > maxTextBytes) throw tooLarge();
    return result;
  };
  const getText = async (file: Awaited<ReturnType<typeof info>>) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt)
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      signal.throwIfAborted();
      const reply = await read('/files/download', { pickcode: file.pickcode });
      if (
        id(reply.file_id) !== file.file_id ||
        Number(reply.file_size) !== file.size
      )
        throw failed();
      const url = new URL(String(reply.file_url));
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        ![
          'cdnfhnfile.115.com',
          'cdnfhnfile.115cdn.net',
          'cdnuni.115.com',
        ].includes(url.hostname)
      )
        throw failed();
      if (attempt && url.hostname === 'cdnfhnfile.115.com') {
        // 115 also serves the same signed object from its 115cdn.net alias.
        url.hostname = 'cdnfhnfile.115cdn.net';
      }
      const response = await request(url, {
        credentials: 'include',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
      }).catch((error: unknown) => {
        if (error instanceof PrgError) throw error;
        return undefined;
      });
      if (response?.status === 429 || response?.status === 503)
        throw new PrgError('prg.error.rate_limited');
      if (!response?.ok) {
        if (
          signal.aborted ||
          attempt === 2 ||
          (response &&
            ![403, 404].includes(response.status) &&
            response.status < 500)
        )
          throw failed();
        continue;
      }
      const bytes = await downloadBytes(response, file.size);
      if (typeof file.sha1 === 'string' && /^[a-f0-9]{40}$/i.test(file.sha1)) {
        const digest = new Uint8Array(
          await crypto.subtle.digest('SHA-1', bytes),
        );
        const hex = Array.from(digest, (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        if (hex !== file.sha1.toLowerCase()) throw failed();
      }
      return bytes;
    }
    throw failed();
  };
  const assertNameAvailable = async (
    directory: string,
    filename: string,
    except?: string,
  ) => {
    const folded = (value: string) => value.normalize('NFC').toLowerCase();
    for (let offset = 0; offset < 10_000;) {
      const url = directoryUrl(directory, offset, 200);
      url.searchParams.set('use_cache', '0');
      const listing = parsePage(await read(url));
      if (directory !== '0' && listing.path.at(-1)?.cid !== directory)
        throw invalid();
      if (
        listing.data.some(
          (entry) =>
            (!except || entry.fid !== except) &&
            folded(entry.n) === folded(filename),
        )
      )
        throw conflict();
      offset += listing.data.length;
      if (offset >= listing.count) return;
      if (!listing.data.length) break;
    }
    throw new PrgError('prg.error.directory_scan_limit');
  };
  const uploadText = async (
    directory: string,
    filename: string,
    bytes: Uint8Array<ArrayBuffer>,
  ) => {
    const init = await request(
      'https://uplb.115.com/3.0/sampleinitupload.php',
      {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        cache: 'no-store',
        body: new URLSearchParams({
          target: 'U_1_' + directory,
          filename,
          filesize: String(bytes.length),
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      },
    );
    if (init.status === 401 || init.status === 403)
      throw new PrgError('prg.error.not_authenticated');
    if (init.status === 429 || init.status === 503)
      throw new PrgError('prg.error.rate_limited');
    if (!init.ok) throw failed();
    const ticket = obj(await init.json());
    if (
      [911, 405, 429].includes(
        Number(ticket.errno ?? ticket.errcode ?? ticket.code),
      )
    ) {
      await pause();
      throw new PrgError('prg.error.rate_limited');
    }
    const dest = new URL(String(ticket.host));
    if (
      dest.origin !== 'https://fhnfile.oss-cn-shenzhen.aliyuncs.com' ||
      dest.username ||
      dest.password ||
      dest.pathname !== '/' ||
      dest.search ||
      dest.hash
    )
      throw failed();
    const form = new FormData();
    form.set('name', filename);
    for (const [key, source] of Object.entries({
      key: 'object',
      policy: 'policy',
      OSSAccessKeyId: 'accessid',
      callback: 'callback',
      signature: 'signature',
    })) {
      const value = ticket[source];
      if (typeof value !== 'string' || !value || value.length > 16384)
        throw failed();
      form.set(key, value);
    }
    form.set('success_action_status', '200');
    form.set(
      'file',
      new Blob([bytes], { type: 'application/octet-stream' }),
      filename,
    );
    signal.throwIfAborted();
    try {
      const response = await request(dest, {
        method: 'POST',
        body: form,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) throw uncertain();
      const reply = obj(await response.json());
      if (reply.state !== true) throw uncertain();
      const file = textFile(reply);
      if (
        file.directory !== directory ||
        file.filename !== filename ||
        file.size !== bytes.length
      )
        throw uncertain();
      return file;
    } catch {
      // The object may already be committed even when the callback was lost.
      throw uncertain();
    }
  };
  const renameFile = (file: string, filename: string) =>
    write('/files/batch_rename', {
      ['files_new_name[' + file + ']']: filename,
    });
  const textResult = ({
    file_id,
    filename,
    size,
  }: Awaited<ReturnType<typeof info>>) => ({ file_id, filename, size });

  switch (method) {
    case 'text.read': {
      const file = await info(fileId(input.file_id));
      return {
        ...textResult(file),
        content_b64: encodeBytes(await getText(file)),
      };
    }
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
        case 'text.write': {
          const bytes = textBytes(input.content_b64);
          const filename = name(input.filename);
          if (new TextEncoder().encode(filename).length > 255) throw invalid();
          const directory = folder();
          await assertNameAvailable(directory, filename);
          return {
            ...textResult(await uploadText(directory, filename, bytes)),
            result: 'created',
          };
        }
        case 'text.update': {
          const bytes = textBytes(input.content_b64);
          const original = await info(fileId(input.file_id));
          const { filename, directory } = original;
          const originalBytes = await getText(original);
          if (
            bytes.length === originalBytes.length &&
            bytes.every((byte, index) => byte === originalBytes[index])
          )
            return { ...textResult(original), result: 'unchanged' };
          await assertNameAvailable(directory, filename, original.file_id);
          const nonce = crypto.randomUUID();
          const staged = await uploadText(
            directory,
            'Cloud115-staged-' + nonce + '.txt',
            bytes,
          );
          const current = await info(original.file_id);
          if (
            current.filename !== filename ||
            current.directory !== directory ||
            current.sha1 !== original.sha1 ||
            current.size !== original.size
          )
            throw conflict();
          const backupName = 'Cloud115-backup-' + nonce + '.txt';
          await renameFile(original.file_id, backupName);
          try {
            const backup = await info(original.file_id);
            if (
              backup.filename !== backupName ||
              backup.directory !== directory
            )
              throw uncertain();
            // A listing can briefly retain the old name after the by-ID lookup has updated.
            await assertNameAvailable(directory, filename, original.file_id);
            await renameFile(staged.file_id, filename);
            const replacement = await info(staged.file_id);
            if (
              replacement.filename !== filename ||
              replacement.directory !== directory ||
              replacement.size !== bytes.length
            )
              throw uncertain();
            try {
              const beforeTrash = await info(original.file_id);
              if (
                beforeTrash.filename !== backupName ||
                beforeTrash.directory !== directory
              )
                throw uncertain();
              await write('/rb/delete', { fid: original.file_id });
            } catch {
              return {
                ...textResult(replacement),
                result: 'updated_backup_retained',
                backup_file_id: original.file_id,
              };
            }
            return { ...textResult(replacement), result: 'updated' };
          } catch {
            if (!signal.aborted) {
              try {
                // An ambiguous rename may have succeeded. Restore only if the name is free.
                const remaining = await info(original.file_id);
                if (
                  remaining.filename === backupName &&
                  remaining.directory === directory
                ) {
                  await assertNameAvailable(
                    directory,
                    filename,
                    original.file_id,
                  );
                  await renameFile(original.file_id, filename);
                }
              } catch {
                // Retain both versions for recovery rather than deleting either.
              }
            }
            throw uncertain();
          }
        }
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
