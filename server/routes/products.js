const express = require('express');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { db } = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload, saveImage, deleteImage, uploadDir } = require('../services/storage');
const { watermarkRaw } = require('../services/watermark');

let sharp;
try {
  sharp = require('sharp');
} catch (e) {
  console.warn('[Products] Sharp is not installed or available:', e.message);
}

const router = express.Router();

// Thumbnail widths the image route will make (a fixed list keeps the CDN cache small).
const THUMB_WIDTHS = [160, 400, 800, 1200];

/** Watermark an original-size image and re-encode it in its own format. */
async function watermarkOriginal(buffer, mime) {
  const toJpeg = mime === 'image/jpeg';
  let pipeline = sharp(buffer).rotate();
  if (toJpeg) pipeline = pipeline.flatten({ background: '#ffffff' }); // JPEG has no transparency
  const marked = await watermarkRaw(await pipeline.raw().toBuffer({ resolveWithObject: true }));
  if (mime === 'image/png') return marked.png().toBuffer();
  if (mime === 'image/webp') return marked.webp({ quality: 92 }).toBuffer();
  return marked.jpeg({ quality: 95, mozjpeg: true }).toBuffer();
}

function getMimeType(fileName) {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.svg') return 'image/svg+xml';
  return 'image/jpeg';
}

/**
 * Retrieve raw binary image Buffer from database, local disk, or remote URL
 */
async function getRawProductBuffer(product) {
  if (product.image_data) {
    return Buffer.from(product.image_data, 'base64');
  }

  if (product.image_url && product.image_url.startsWith('/uploads/')) {
    const filename = path.basename(product.image_url);
    const filePath = path.join(uploadDir, filename);
    if (fs.existsSync(filePath)) {
      return await fs.promises.readFile(filePath);
    }
  }

  if (product.image_url && (product.image_url.startsWith('http://') || product.image_url.startsWith('https://'))) {
    const response = await fetch(product.image_url);
    if (!response.ok) {
      throw new Error(`Failed to fetch remote image: ${response.statusText}`);
    }
    const arrayBuf = await response.arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  return null;
}

function formatProduct(product, req) {
  if (!product) return product;
  let imageUrl = product.image_url;

  // If product has image_data or points to local/api endpoints, resolve with host
  if (imageUrl && (imageUrl.startsWith('/api/') || imageUrl.startsWith('/uploads/'))) {
    const host = req.get('host');
    if (host) {
      const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
      imageUrl = `${protocol}://${host}${imageUrl}`;
    }
  }

  return {
    ...product,
    image_url: imageUrl,
    image_data: undefined, // Do not send large base64 payload in list JSON
  };
}

/**
 * GET /api/products?q=
 * Search products by DC code or product name (partial matches work).
 * If no search query, returns all products ordered by creation date.
 */
router.get('/', async (req, res) => {
  try {
    const q = req.query.q ? req.query.q.trim() : '';

    let querySql;
    let queryArgs = [];

    if (q) {
      const searchPattern = `%${q}%`;
      querySql = `
        SELECT id, dc_code, product_name, image_url, public_id, file_name, created_at
        FROM products
        WHERE dc_code LIKE ? OR product_name LIKE ?
        ORDER BY created_at DESC
      `;
      queryArgs = [searchPattern, searchPattern];
    } else {
      querySql = `
        SELECT id, dc_code, product_name, image_url, public_id, file_name, created_at
        FROM products
        ORDER BY created_at DESC
      `;
    }

    const result = await db.execute({
      sql: querySql,
      args: queryArgs,
    });

    return res.json({
      count: result.rows.length,
      products: result.rows.map((p) => formatProduct(p, req)),
    });
  } catch (err) {
    console.error('[Products] Fetch error:', err);
    return res.status(500).json({ error: 'Failed to fetch products.' });
  }
});

/**
 * GET /api/products/:id
 * Get single product by ID
 */
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await db.execute({
      sql: 'SELECT id, dc_code, product_name, image_url, public_id, file_name, created_at FROM products WHERE id = ? LIMIT 1',
      args: [id],
    });

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    return res.json({ product: formatProduct(result.rows[0], req) });
  } catch (err) {
    console.error('[Products] Get by id error:', err);
    return res.status(500).json({ error: 'Failed to get product details.' });
  }
});

/**
 * GET /api/products/:id/image
 * Streams persistent product image from database or local disk
 */
router.get('/:id/image', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await db.execute({
      sql: 'SELECT id, image_data, image_url, file_name FROM products WHERE id = ? LIMIT 1',
      args: [id],
    });

    if (result.rows.length === 0) {
      return res.status(404).send('Image not found');
    }

    const product = result.rows[0];

    // If persistent base64 data exists in database (Turso)
    if (product.image_data) {
      const buffer = Buffer.from(product.image_data, 'base64');
      // Long cache in browsers and on Vercel's CDN (s-maxage), so each picture/size is built only once.
      // A replaced picture gets a new ?v= URL, so nothing stale is shown.
      res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');

      // ?w=400 etc.: small WebP thumbnail for the grid instead of the full 2000px photo.
      const width = THUMB_WIDTHS.includes(Number(req.query.w)) ? Number(req.query.w) : null;
      if (width && sharp) {
        try {
          const thumb = await sharp(buffer)
            .rotate()
            .resize(width, width, { fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#ffffff' })
            .webp({ quality: 78 })
            .toBuffer();
          res.setHeader('Content-Type', 'image/webp');
          return res.send(thumb);
        } catch (thumbErr) {
          console.warn('[Products] Thumbnail failed, sending full image:', thumbErr.message);
        }
      }

      res.setHeader('Content-Type', getMimeType(product.file_name));
      return res.send(buffer);
    }

    // If it is a Cloudinary or remote image URL, redirect
    if (product.image_url && (product.image_url.startsWith('http://') || product.image_url.startsWith('https://')) && !product.image_url.includes(`/api/products/${id}/image`)) {
      return res.redirect(product.image_url);
    }

    // If local disk file exists
    if (product.image_url && product.image_url.startsWith('/uploads/')) {
      const filename = path.basename(product.image_url);
      const filePath = path.join(uploadDir, filename);
      if (fs.existsSync(filePath)) {
        return res.sendFile(filePath);
      }
    }

    return res.status(404).send('Image file not found on server');
  } catch (err) {
    console.error('[Products] Error serving image:', err);
    return res.status(500).send('Error serving image file');
  }
});

/**
 * GET /api/products/:id/download
 * Sends image as a download, cropped nicely & resized to 1080x1080 (or custom size/original)
 * Query params:
 *  - size: 1080 (default) | number (width) | 'original'
 *  - height: number (default = size, i.e. square); e.g. size=870&height=1131
 *  - fit: 'cover' (center square crop, default) | 'contain' (fit with white background padding)
 */
router.get('/:id/download', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await db.execute({
      sql: 'SELECT id, dc_code, product_name, image_url, image_data, public_id, file_name FROM products WHERE id = ? LIMIT 1',
      args: [id],
    });

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const product = result.rows[0];
    const originalExt = path.extname(product.file_name || product.image_url) || '.jpg';
    const safeTitle = (product.product_name || 'product').replace(/[^a-zA-Z0-9_-]/g, '_');

    // Parse requested size and fit mode
    // Default size is 1080x1080 square
    // size = width; height defaults to the same (square). e.g. size=870&height=1131 for portrait.
    const reqSize = req.query.size;
    const isOriginal = reqSize === 'original' || reqSize === '0';
    const clampDim = (v) => Math.min(Math.max(v, 16), 4000);
    const targetW = !isOriginal ? clampDim(parseInt(reqSize, 10) || 1080) : null;
    const targetH = !isOriginal ? clampDim(parseInt(req.query.height, 10) || targetW) : null;
    const fitMode = req.query.fit === 'contain' ? 'contain' : 'cover';

    const rawBuffer = await getRawProductBuffer(product);
    if (!rawBuffer) {
      return res.status(404).json({ error: 'Image file could not be found or loaded.' });
    }

    // Downloads are public, and every one carries the SPAR watermark.
    const addWatermark = true;

    // Original size: keep the source format and dimensions, add the SPAR watermark.
    if (isOriginal || !sharp) {
      const mime = getMimeType(product.file_name || product.image_url);
      const downloadFilename = `SPAR_${product.dc_code}_${safeTitle}_original${originalExt}`;
      let body = rawBuffer;
      if (sharp && addWatermark) {
        try {
          body = await watermarkOriginal(rawBuffer, mime);
        } catch (wmError) {
          console.warn('[Products] Watermarking original failed, sending it unmarked:', wmError.message);
        }
      }
      res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename}"`);
      res.setHeader('Content-Type', mime);
      return res.send(body);
    }

    // Process image with Sharp:
    // 1. Auto-orient based on EXIF (prevents smartphone photos from appearing sideways)
    // 2. Crop nicely and resize to targetW x targetH (1080x1080 by default)
    // 3. Flatten transparent backgrounds against crisp white (#ffffff)
    // 4. Add the SPAR watermark, centred
    // 5. Output optimized high-quality JPEG
    try {
      let pipeline = sharp(rawBuffer).rotate();

      if (fitMode === 'cover') {
        // Centre-crop to the target shape
        pipeline = pipeline.resize(targetW, targetH, {
          fit: 'cover',
          position: 'center',
        });
      } else {
        // Fit the full image inside the target on a clean white background
        pipeline = pipeline.resize(targetW, targetH, {
          fit: 'contain',
          background: { r: 255, g: 255, b: 255, alpha: 1 },
        });
      }

      pipeline = pipeline.flatten({ background: '#ffffff' });
      if (addWatermark) {
        // Render to raw pixels first so the watermark goes on top of the finished square.
        pipeline = await watermarkRaw(await pipeline.raw().toBuffer({ resolveWithObject: true }));
      }
      const processedBuffer = await pipeline.jpeg({ quality: 92, mozjpeg: true }).toBuffer();

      const downloadFilename = `SPAR_${product.dc_code}_${safeTitle}_${targetW}x${targetH}.jpg`;
      res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename}"`);
      res.setHeader('Content-Type', 'image/jpeg');
      return res.send(processedBuffer);
    } catch (sharpError) {
      console.warn(`[Products] Sharp ${targetW}x${targetH} processing failed, falling back to original:`, sharpError.message);
      const mime = getMimeType(product.file_name || product.image_url);
      const downloadFilename = `SPAR_${product.dc_code}_${safeTitle}${originalExt}`;
      res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename}"`);
      res.setHeader('Content-Type', mime);
      return res.send(rawBuffer);
    }

  } catch (err) {
    console.error('[Products] Download error:', err);
    return res.status(500).json({ error: 'Failed to process download request.' });
  }
});

/**
 * POST /api/products (Protected)
 * Admin uploads an image with DC code and product name
 */
router.post('/', authMiddleware, (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File size exceeds limit. Maximum allowed size is 5MB.' });
      }
      return res.status(400).json({ error: err.message || 'File upload error.' });
    }
    next();
  });
}, async (req, res) => {
  try {
    // At least one of DC code / product name. Bulk upload sends whatever the file name had:
    // no code → saved with a blank DC code; no name → the DC code is used as the name.
    const code = (req.body.dc_code || '').trim();
    const name = (req.body.product_name || '').trim() || code;

    if (!code && !name) {
      return res.status(400).json({ error: 'A DC code or a product name is required.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Product image file is required.' });
    }

    const saved = await saveImage(req.file, code || 'spar');

    const insertResult = await db.execute({
      sql: `
        INSERT INTO products (dc_code, product_name, image_url, public_id, file_name, image_data)
        VALUES (?, ?, ?, ?, ?, ?)
        RETURNING id, dc_code, product_name, image_url, public_id, file_name, created_at
      `,
      args: [
        code,
        name,
        saved.image_url,
        saved.public_id,
        saved.file_name,
        saved.image_data || null,
      ],
    });

    const newProduct = insertResult.rows[0];

    // If image_data is stored in DB, route image_url to persistent streaming endpoint
    if (saved.image_data) {
      const persistentPath = `/api/products/${newProduct.id}/image`;
      await db.execute({
        sql: 'UPDATE products SET image_url = ? WHERE id = ?',
        args: [persistentPath, newProduct.id],
      });
      newProduct.image_url = persistentPath;
    }

    return res.status(201).json({
      message: 'Product image uploaded successfully.',
      product: formatProduct(newProduct, req),
    });
  } catch (err) {
    console.error('[Products] Upload error:', err);
    return res.status(500).json({ error: 'Failed to create product entry.' });
  }
});

/**
 * PUT /api/products/:id (Protected)
 * Admin edits DC code, name, or replaces image
 */
router.put('/:id', authMiddleware, (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File size exceeds limit. Maximum allowed size is 5MB.' });
      }
      return res.status(400).json({ error: err.message || 'File upload error.' });
    }
    next();
  });
}, async (req, res) => {
  try {
    const { id } = req.params;
    const { dc_code, product_name } = req.body;

    const existingResult = await db.execute({
      sql: 'SELECT id, dc_code, product_name, image_url, image_data, public_id, file_name FROM products WHERE id = ? LIMIT 1',
      args: [id],
    });

    if (existingResult.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const current = existingResult.rows[0];
    const newDcCode = (dc_code && dc_code.trim()) ? dc_code.trim() : current.dc_code;
    const newProductName = (product_name && product_name.trim()) ? product_name.trim() : current.product_name;

    let newImageUrl = current.image_url;
    let newPublicId = current.public_id;
    let newFileName = current.file_name;
    let newImageData = current.image_data;

    // If a replacement image was uploaded
    if (req.file) {
      const saved = await saveImage(req.file, newDcCode);

      // Delete old image asset
      await deleteImage(current.public_id, current.image_url);

      // ?v= gives the new picture a new URL; the image route is cached as immutable.
      newImageUrl = saved.image_data ? `/api/products/${id}/image?v=${Date.now()}` : saved.image_url;
      newPublicId = saved.public_id;
      newFileName = saved.file_name;
      newImageData = saved.image_data || null;
    }

    await db.execute({
      sql: `
        UPDATE products
        SET dc_code = ?, product_name = ?, image_url = ?, public_id = ?, file_name = ?, image_data = ?
        WHERE id = ?
      `,
      args: [newDcCode, newProductName, newImageUrl, newPublicId, newFileName, newImageData, id],
    });

    const updatedResult = await db.execute({
      sql: 'SELECT id, dc_code, product_name, image_url, public_id, file_name, created_at FROM products WHERE id = ? LIMIT 1',
      args: [id],
    });

    return res.json({
      message: 'Product updated successfully.',
      product: formatProduct(updatedResult.rows[0], req),
    });
  } catch (err) {
    console.error('[Products] Update error:', err);
    return res.status(500).json({ error: 'Failed to update product.' });
  }
});

/**
 * DELETE /api/products/:id (Protected)
 * Admin deletes product and its image file
 */
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    const existingResult = await db.execute({
      sql: 'SELECT id, dc_code, product_name, image_url, public_id, file_name FROM products WHERE id = ? LIMIT 1',
      args: [id],
    });

    if (existingResult.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const current = existingResult.rows[0];

    // Delete image asset from Cloudinary or local uploads
    await deleteImage(current.public_id, current.image_url);

    // Delete from database
    await db.execute({
      sql: 'DELETE FROM products WHERE id = ?',
      args: [id],
    });

    return res.json({
      message: 'Product and image deleted successfully.',
      id: current.id,
    });
  } catch (err) {
    console.error('[Products] Delete error:', err);
    return res.status(500).json({ error: 'Failed to delete product.' });
  }
});

module.exports = router;
