import axios from 'axios';
import { getDownloadUrl, getImageUrl } from '../services/api';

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

/**
 * Client-side HTML5 Canvas fallback to crop and resize the image (1080x1080 by default)
 */
async function cropAndDownloadViaCanvas(product, size = 1080, height, fit = 'contain', filename) {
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
    const response = await axios.get(downloadUrl, { responseType: 'blob' });

    const blob = new Blob([response.data], {
      type: response.headers['content-type'] || 'image/jpeg',
    });
    const blobUrl = window.URL.createObjectURL(blob);
    triggerDownload(blobUrl, filename);
    return true;
  } catch (error) {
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
