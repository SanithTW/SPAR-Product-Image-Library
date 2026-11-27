import axios from 'axios';
import { getDownloadUrl, getImageUrl, authHeaders, getGuestAccess } from '../services/api';
import sparLogo from '../assets/spar-watermark.png';

/**
 * Triggers a client-side file download for a blob or data URL
 */
function triggerDownload(url, filename) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    try {
      window.URL.revokeObjectURL(url);
    } catch {
      // Ignored
    }
  }, 1500);
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

/**
 * SPAR watermark centred over the image, fitting inside 60% of it — same as the server watermark.
 * The PNG is already semi-transparent, so it is drawn as-is.
 */
function drawWatermark(ctx, logo, width, height) {
  if (!logo) return;
  const scale = Math.min((width * 0.6) / logo.naturalWidth, (height * 0.6) / logo.naturalHeight);
  const w = Math.round(logo.naturalWidth * scale);
  const h = Math.round(logo.naturalHeight * scale);
  ctx.drawImage(logo, Math.round((width - w) / 2), Math.round((height - h) / 2), w, h);
}

/**
 * Client-side HTML5 Canvas fallback to crop and resize the image (1080x1080 by default)
 */
async function cropAndDownloadViaCanvas(product, size = 1080, height, fit = 'contain', filename) {
  const logo = await loadImage(sparLogo).catch(() => null);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const targetW = typeof size === 'number' ? size : 1080;
        const targetH = typeof height === 'number' ? height : targetW;
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');

        if (!ctx) {
          throw new Error('Canvas 2D context not available');
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // Clean white background (standard for product photography)
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);

        const nw = img.naturalWidth;
        const nh = img.naturalHeight;

        if (fit === 'contain') {
          // Proportionally scale to fit inside the target with white margins
          const scale = Math.min(targetW / nw, targetH / nh);
          const dw = nw * scale;
          const dh = nh * scale;
          ctx.drawImage(img, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
        } else {
          // Centre-crop to the target shape
          const scale = Math.max(targetW / nw, targetH / nh);
          const sw = targetW / scale;
          const sh = targetH / scale;
          ctx.drawImage(img, (nw - sw) / 2, (nh - sh) / 2, sw, sh, 0, 0, targetW, targetH);
        }

        // Admins always get the watermark; code holders follow their code's setting.
        const isAdmin = Boolean(localStorage.getItem('spar_admin_token'));
        if (isAdmin || getGuestAccess()?.watermark !== false) drawWatermark(ctx, logo, targetW, targetH);

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Canvas toBlob failed'));
              return;
            }
            const blobUrl = window.URL.createObjectURL(blob);
            triggerDownload(blobUrl, filename);
            resolve(true);
          },
          'image/jpeg',
          0.93
        );
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = (err) => reject(new Error('Failed to load image for canvas cropping: ' + err));
    img.src = getImageUrl(product.image_url);
  });
}

/**
 * Downloads a product image nicely cropped and resized to 1080x1080 (or custom size/fit).
 * 
 * @param {object} product - Product record
 * @param {object} [options] - Options:
 *    - size: 1080 | 'original' (default: 1080) — the width
 *    - height: optional, defaults to size (square); e.g. { size: 870, height: 1131 }
 *    - fit: 'contain' (full fit with white padding, default) | 'cover' (center crop)
 */
export async function downloadProductImage(product, options = {}) {
  const size = options.size !== undefined ? options.size : 1080;
  const height = size === 'original' ? undefined : options.height ?? size;
  const fit = options.fit || 'contain';

  const safeTitle = (product.product_name || 'product').replace(/[^a-zA-Z0-9_-]/g, '_');
  const originalExt = product.file_name ? product.file_name.substring(product.file_name.lastIndexOf('.')) : '.jpg';
  const sizeSuffix = size === 'original' ? 'original' : `${size}x${height}`;
  const filename = size === 'original' 
    ? `SPAR_${product.dc_code}_${safeTitle}_original${originalExt}`
    : `SPAR_${product.dc_code}_${safeTitle}_${sizeSuffix}.jpg`;

  try {
    const downloadUrl = getDownloadUrl(product.id, { size, height, fit });
    const response = await axios.get(downloadUrl, {
      responseType: 'blob',
      headers: authHeaders(),
    });

    const blob = new Blob([response.data], {
      type: response.headers['content-type'] || 'image/jpeg',
    });
    const blobUrl = window.URL.createObjectURL(blob);
    triggerDownload(blobUrl, filename);
    return true;
  } catch (error) {
    // No access (no code, or it expired/was deleted): let the caller ask for a code instead of working around it.
    if (error.response?.status === 401 || error.response?.status === 403) {
      const accessError = new Error('An access code is required to download images.');
      accessError.accessRequired = true;
      throw accessError;
    }
    console.warn('[Download] Direct server route encountered an issue, trying client canvas fallback:', error);
    try {
      await cropAndDownloadViaCanvas(product, size, height, fit, filename);
      return true;
    } catch (canvasErr) {
      console.error('[Download] Canvas cropper fallback also failed:', canvasErr);
      return false;
    }
  }
}
