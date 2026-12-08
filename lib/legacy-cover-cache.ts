// Content scripts on 115 can read the UserScript's site-origin database
// in the same browser profile. The extension worker has a separate origin.
const legacyName = 'explorer_cover_db';
let opening: Promise<IDBDatabase | undefined> | undefined;

async function openLegacyCache() {
  if (!(await indexedDB.databases()).some((db) => db.name === legacyName))
    return;
  return new Promise<IDBDatabase | undefined>((resolve) => {
    const request = indexedDB.open(legacyName);
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => resolve(undefined);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('covers')) {
        db.close();
        resolve(undefined);
        return;
      }
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
  });
}

export async function readLegacyCover(
  fid: string,
): Promise<string | undefined> {
  try {
    const db = await (opening ??= openLegacyCache().catch(() => undefined));
    if (!db) return;
    const image = await new Promise<unknown>((resolve) => {
      const request = db.transaction('covers').objectStore('covers').get(fid);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
    });
    if (
      !(image instanceof Blob) ||
      !image.size ||
      image.size > 2 * 1024 * 1024 ||
      !/^image\/(jpeg|png|webp|avif|gif)$/i.test(image.type)
    )
      return;
    const decoded = await createImageBitmap(image);
    decoded.close();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(image);
    });
  } catch {
    return;
  }
}
