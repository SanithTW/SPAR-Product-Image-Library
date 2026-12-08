import { uploadProduct, updateProduct } from '../services/api';

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const MAX_SIDE = 2000; // same size as the library's bulk imports
const MAX_BYTES = 4 * 1024 * 1024; // stay under the server's 5 MB limit (and Vercel's 4.5 MB body limit)
const CONCURRENCY = 3;

export const isImageFile = (file) => IMAGE_EXT.test(file.name);

/**
 * Read the DC code and product name from an image file name.
 *   "3017088 Munchee Kalo 140G.jpg"   → { dcCode: '3017088', name: 'Munchee Kalo 140G' }
 *   "3017088.jpg"                     → { dcCode: '3017088', name: '' }
 *   "Munchee Kalo 140G.jpg"           → { dcCode: '', name: 'Munchee Kalo 140G' }
 *   "Munchee Kalo 140G - 3017088.jpg" → { dcCode: '3017088', name: 'Munchee Kalo 140G' }
 */
export function parseImageName(fileName) {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const lead = base.match(/^(\d{4,})(?:\s*[-–—.]\s*|\s+|$)(.*)$/);
  if (lead) return { dcCode: lead[1], name: lead[2].trim() };

  const trail = base.match(/^(.+?)(?:\s*[-–—]\s*|\s+)(\d{7})$/);
  if (trail) return { dcCode: trail[2], name: trail[1].trim() };

  return { dcCode: '', name: base };
}

const normName = (s) =>
  (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Decide what happens to each file:
 *   add       - new product
 *   replace   - product already in the library and "replace" is on (targets: every matching product)
 *   exists    - product already in the library, left as it is
 *   duplicate - another file in this batch has the same DC code / name
 *   invalid   - no DC code or name could be read
 */
export function planUploads(files, products, replaceExisting) {
  const byCode = new Map();
  const byName = new Map();
  for (const p of products) {
    const code = (p.dc_code || '').trim();
    if (code) byCode.set(code, [...(byCode.get(code) || []), p]);
    const n = normName(p.product_name);
    if (n) byName.set(n, [...(byName.get(n) || []), p]);
  }

  const seen = new Set();
  return files.map((file, index) => {
    const { dcCode, name } = parseImageName(file.name);
    const item = { id: index, file, dcCode, name, targets: [] };
    const key = dcCode ? `c:${dcCode}` : `n:${normName(name)}`;

    if (!dcCode && !normName(name)) return { ...item, action: 'invalid' };
    if (seen.has(key)) return { ...item, action: 'duplicate' };
    seen.add(key);

    // A DC code decides the match; a file with only a name is matched by name.
    const existing = dcCode ? byCode.get(dcCode) || [] : byName.get(normName(name)) || [];
    if (existing.length) {
      return { ...item, targets: existing, action: replaceExisting ? 'replace' : 'exists' };
    }
    return { ...item, action: 'add' };
  });
}

/** Shrink to at most 2000px and re-encode as JPEG on white (transparent PNGs get a white background). */
async function prepareImage(file, outName) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  const toBlob = (q) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));
  let blob = await toBlob(0.9);
  for (const q of [0.8, 0.7]) {
    if (blob && blob.size <= MAX_BYTES) break;
    blob = await toBlob(q);
  }
  if (!blob) throw new Error('Could not read this image');
  return new File([blob], outName, { type: 'image/jpeg' });
}

const jpgName = (item) => `${(item.dcCode || item.name).replace(/[<>:"/\\|?*]/g, '') || 'product'}.jpg`;

async function saveOne(item) {
  const image = await prepareImage(item.file, jpgName(item));

  if (item.action === 'add') {
    const form = new FormData();
    form.append('dc_code', item.dcCode);
    form.append('product_name', item.name || item.dcCode);
    form.append('image', image);
    await uploadProduct(form);
    return;
  }

  // replace: new picture for every product with this code/name; code and name stay as they are
  for (const target of item.targets) {
    const form = new FormData();
    form.append('image', image);
    await updateProduct(target.id, form);
  }
}

/**
 * Save every 'add' and 'replace' item. onItem(id, patch) reports each item's status:
 * 'saving' → 'added' | 'replaced' | 'failed' (with error).
 * Stops early when signal is aborted or the admin session has expired.
 * @returns {{ sessionExpired: boolean }}
 */
export async function runUploads(plan, { onItem, signal }) {
  const queue = plan.filter((i) => i.action === 'add' || i.action === 'replace');
  let next = 0;
  let sessionExpired = false;

  const worker = async () => {
    while (next < queue.length && !signal?.aborted && !sessionExpired) {
      const item = queue[next++];
      onItem(item.id, { status: 'saving' });
      try {
        await saveOne(item);
        onItem(item.id, { status: item.action === 'add' ? 'added' : 'replaced' });
      } catch (err) {
        const status = err.response?.status;
        if (status === 401 || status === 403) sessionExpired = true;
        onItem(item.id, {
          status: 'failed',
          error: err.response?.data?.error || err.message || 'Upload failed',
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return { sessionExpired };
}
