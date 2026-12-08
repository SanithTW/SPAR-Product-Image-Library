import React, { useEffect, useRef, useState } from 'react';
import { getProducts } from '../services/api';
import { isImageFile, planUploads, runUploads } from '../utils/bulkUpload';

const SKIP_TEXT = {
  exists: 'Already in library, skipped',
  duplicate: 'Same DC code / name as another file, skipped',
  invalid: 'No DC code or name in the file name',
};

function statusText(item) {
  if (item.status === 'added') return 'Added';
  if (item.status === 'replaced') return item.targets.length > 1 ? `Replaced (${item.targets.length} products)` : 'Replaced';
  if (item.status === 'failed') return `Failed: ${item.error}`;
  if (item.status === 'saving') return 'Saving…';
  if (item.action === 'add' || item.action === 'replace') return 'Waiting';
  return SKIP_TEXT[item.action];
}

function statusClass(item) {
  if (item.status === 'added' || item.status === 'replaced') return 'ok';
  if (item.status === 'failed' || item.action === 'invalid') return 'bad';
  if (item.action === 'exists' || item.action === 'duplicate') return 'skip';
  return '';
}

/**
 * Admin bulk upload: choose many images (or a folder). The DC code and/or product name are read
 * from each file name and the images are saved straight away.
 */
export default function BulkUploadPanel({ onSaved }) {
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [items, setItems] = useState([]);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState(null); // { kind: 'ok' | 'warn' | 'error', text }
  const [isDragging, setIsDragging] = useState(false);
  const filesRef = useRef(null);
  const folderRef = useRef(null);
  const abortRef = useRef(null);

  // Stop starting new uploads if the workspace is closed mid-batch.
  useEffect(() => () => abortRef.current?.abort(), []);

  const start = async (fileList) => {
    if (running) return;
    const files = Array.from(fileList || []).filter(isImageFile);
    if (filesRef.current) filesRef.current.value = '';
    if (folderRef.current) folderRef.current.value = '';
    if (!files.length) {
      setNotice({ kind: 'error', text: 'No JPG, PNG or WEBP images found in what you chose.' });
      return;
    }

    setRunning(true);
    setNotice(null);
    setItems([]);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      // Fresh list so codes added since the workspace opened are seen as existing.
      const { products = [] } = await getProducts();
      const plan = planUploads(files, products, replaceExisting);
      setItems(plan);

      const results = new Map();
      const { sessionExpired } = await runUploads(plan, {
        signal: controller.signal,
        onItem: (id, patch) => {
          results.set(id, { ...results.get(id), ...patch });
          setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
        },
      });

      const final = plan.map((it) => ({ ...it, ...results.get(it.id) }));
      const count = (fn) => final.filter(fn).length;
      const added = count((i) => i.status === 'added');
      const replaced = count((i) => i.status === 'replaced');
      const failed = count((i) => i.status === 'failed');
      const skipped = count((i) => i.action === 'exists' || i.action === 'duplicate' || i.action === 'invalid');
      const notRun = count((i) => (i.action === 'add' || i.action === 'replace') && !i.status);

      const parts = [`${added} added`];
      if (replaced) parts.push(`${replaced} replaced`);
      if (skipped) parts.push(`${skipped} skipped`);
      if (failed) parts.push(`${failed} failed`);
      if (notRun) parts.push(`${notRun} not saved`);
      let text = `${parts.join(' · ')}.`;
      if (sessionExpired) text += ' Your admin session expired. Sign in again and upload the rest.';
      else if (controller.signal.aborted) text += ' Stopped.';
      setNotice({ kind: failed || notRun || sessionExpired ? 'warn' : 'ok', text });

      if (added || replaced) onSaved?.();
    } catch (err) {
      setNotice({ kind: 'error', text: err.response?.data?.error || err.message || 'Bulk upload failed.' });
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const toSave = items.filter((i) => i.action === 'add' || i.action === 'replace');
  const done = toSave.filter((i) => i.status && i.status !== 'saving').length;
  const pct = toSave.length ? Math.round((done / toSave.length) * 100) : 0;

  const stopDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="upload-panel">
      <div>
        <h3>Bulk upload images</h3>
        <p>
          Name each image with its DC code, its product name, or both (e.g. <code>3017088 Munchee Kalo 140G.jpg</code>).
          Images are saved as soon as you choose them.
        </p>
      </div>

      <div
        className={`dropzone bulk-upload-drop ${isDragging ? 'dragging' : ''} ${running ? 'busy' : ''}`}
        onDragOver={(e) => { stopDrag(e); if (!running) setIsDragging(true); }}
        onDragEnter={(e) => { stopDrag(e); if (!running) setIsDragging(true); }}
        onDragLeave={(e) => { stopDrag(e); setIsDragging(false); }}
        onDrop={(e) => { stopDrag(e); setIsDragging(false); start(e.dataTransfer.files); }}
      >
        <span className="upload-icon">{isDragging ? '📥' : '↑'}</span>
        <strong>{running ? 'Uploading…' : isDragging ? 'Drop images here' : 'Drag & drop many images here'}</strong>
        <div className="bulk-upload-buttons">
          <button type="button" className="table-btn" disabled={running} onClick={() => filesRef.current?.click()}>
            Choose images
          </button>
          <button type="button" className="table-btn" disabled={running} onClick={() => folderRef.current?.click()}>
            Choose folder
          </button>
        </div>
        <small>JPG, PNG, WEBP · large photos are shrunk to 2000 px automatically</small>
        <input
          ref={filesRef}
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp"
          onChange={(e) => start(e.target.files)}
        />
        <input
          ref={folderRef}
          type="file"
          webkitdirectory=""
          directory=""
          onChange={(e) => start(e.target.files)}
        />
      </div>

      <label className="bulk-upload-check">
        <input
          type="checkbox"
          checked={replaceExisting}
          onChange={(e) => setReplaceExisting(e.target.checked)}
          disabled={running}
        />
        Replace the picture of products already in the library
        <span>(off: those files are skipped)</span>
      </label>

      {running && toSave.length > 0 && (
        <div className="bulk-progress">
          <div className="bulk-progress-label">
            <span>Saving images… {done} / {toSave.length}</span>
            <span>{pct}%</span>
          </div>
          <div className="bulk-progress-track"><div style={{ width: `${pct}%` }} /></div>
          <button type="button" className="table-btn" onClick={() => abortRef.current?.abort()}>
            Stop
          </button>
        </div>
      )}
      {running && !items.length && <div className="bulk-note">Checking the library…</div>}

      {notice && (
        <div className={`bulk-note ${notice.kind === 'ok' ? 'bulk-note-ok' : notice.kind === 'warn' ? 'bulk-note-warn' : 'bulk-note-error'}`}>
          {notice.text}
        </div>
      )}

      {items.length > 0 && (
        <div className="bulk-upload-list">
          {items.map((item) => (
            <div key={item.id} className="bulk-upload-row">
              <span className="file" title={item.file.name}>{item.file.name}</span>
              <span className="code">{item.dcCode || '—'}</span>
              <span className="name" title={item.name}>{item.name || (item.dcCode ? '(name = DC code)' : '')}</span>
              <span className={`state ${statusClass(item)}`} title={statusText(item)}>{statusText(item)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
