import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getProducts } from '../services/api';
import ProductCard from '../components/ProductCard';
import ImagePreviewModal from '../components/ImagePreviewModal';
import BulkDownloadModal from '../components/BulkDownloadModal';
import { downloadProductImage } from '../utils/downloadHelper';

// Cards are added to the page in batches as you scroll, instead of all 3,000+ at once.
const PAGE_SIZE = 48;

/** Every word typed must appear in the DC code or the product name (any order, any case). */
function matchesSearch(product, words) {
  const text = `${product.dc_code || ''} ${product.product_name || ''}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

export default function SearchHome({ refreshTrigger }) {
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [allProducts, setAllProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [previewProduct, setPreviewProduct] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const sentinelRef = useRef(null);

  // Load the whole list once (and again after admin changes); searching then happens instantly in the browser.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getProducts()
      .then((data) => !cancelled && setAllProducts(data.products || []))
      .catch((err) => console.error('[SearchHome] Fetch error:', err))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [refreshTrigger]);

  const products = useMemo(() => {
    const words = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? allProducts.filter((p) => matchesSearch(p, words)) : allProducts;
  }, [allProducts, searchQuery]);

  // New search → start again from the first batch.
  useEffect(() => setVisibleCount(PAGE_SIZE), [searchQuery]);

  // Show the next batch when the bottom of the grid comes near the screen.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || visibleCount >= products.length) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) setVisibleCount((n) => n + PAGE_SIZE);
      },
      { rootMargin: '800px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, products.length]);

  // Trigger search on button click or enter
  const handleSearchSubmit = (e) => {
    if (e) e.preventDefault();
    setSearchQuery(searchInput.trim());
  };

  const handleDownload = async (product, options = { size: 1080, fit: 'contain' }) => {
    try {
      setDownloadingId(product.id);
      await downloadProductImage(product, options);
    } catch (err) {
      console.error('Download error:', err);
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <>
      {/* Hero Section */}
      <section className="hero">
        <div className="hero-inner">
          <span className="eyebrow">
            <i></i> SPAR Product Image Library
          </span>
          <h1>Find the right product image. Fast.</h1>
          <p>Search by DC code or product name, preview, and download auto-formatted in 1080 × 1080 px.</p>
          
          <form onSubmit={handleSearchSubmit} className="search-shell">
            <input
              id="searchInput"
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                // Also live search as user types
                setSearchQuery(e.target.value.trim());
              }}
              placeholder="Search DC code or product name…  e.g. 1002 or rice"
            />
            <button id="searchBtn" type="submit">
              Search products
            </button>
          </form>

          <div className="hero-meta">
            <span><strong>{products.length}</strong> product assets</span>
            <span>•</span>
            <span>DC code + product name search</span>
            <span>•</span>
            <span>⚡ Standard 1080 × 1080 HQ Crop</span>
          </div>
        </div>
      </section>

      {/* Main Content */}
      <main>
        <div className="toolbar">
          <div>
            <h2 className="section-title">Product library</h2>
            <p className="section-sub" id="resultText">
              {searchQuery
                ? `Found ${products.length} matching product${products.length === 1 ? '' : 's'} for “${searchQuery}”`
                : 'Showing all sample products'}
            </p>
          </div>
          <div className="toolbar-actions">
            <button type="button" className="bulk-download-btn" onClick={() => setBulkOpen(true)}>
              ⬇ Bulk download
            </button>
          </div>
        </div>

        {/* Product Grid */}
        <div className="grid" id="grid">
          {products.slice(0, visibleCount).map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              onPreview={(p) => setPreviewProduct(p)}
              onDownload={handleDownload}
              isDownloading={downloadingId === product.id}
            />
          ))}
        </div>
        {visibleCount < products.length && <div ref={sentinelRef} style={{ height: 1 }} aria-hidden="true" />}

        {/* Empty State */}
        {!loading && products.length === 0 && (
          <div className="empty" id="empty" style={{ display: 'block' }}>
            No products matched your search.
            <br />
            Try another DC code or product name.
          </div>
        )}
      </main>

      {/* Footer */}
      <footer>
        <span>SPAR Product Image Library · Official portal</span>
        <span>Light / Dark mode · Responsive desktop + mobile</span>
      </footer>

      {bulkOpen && <BulkDownloadModal onClose={() => setBulkOpen(false)} />}

      {/* Full Preview Modal */}
      {previewProduct && (
        <ImagePreviewModal
          product={previewProduct}
          onClose={() => setPreviewProduct(null)}
          onDownload={handleDownload}
          isDownloading={downloadingId === previewProduct.id}
        />
      )}
    </>
  );
}
