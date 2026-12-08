import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
});

// Access codes were removed; drop any code a browser still has saved from before.
try {
  localStorage.removeItem('spar_download_access');
} catch {
  // Storage blocked: nothing saved.
}

/** Admin token if signed in, otherwise null. */
export function getAuthToken() {
  return localStorage.getItem('spar_admin_token') || null;
}

// Interceptor to attach JWT token to all requests if available
api.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
}, (error) => {
  return Promise.reject(error);
});

export const getProducts = async (q = '') => {
  const params = q ? { q } : {};
  const response = await api.get('/products', { params });
  return response.data;
};

export const getProductById = async (id) => {
  const response = await api.get(`/products/${id}`);
  return response.data;
};

export const uploadProduct = async (formData) => {
  const response = await api.post('/products', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  return response.data;
};

export const updateProduct = async (id, formData) => {
  const response = await api.put(`/products/${id}`, formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  return response.data;
};

export const deleteProduct = async (id) => {
  const response = await api.delete(`/products/${id}`);
  return response.data;
};

export const loginAdmin = async (username, password) => {
  const response = await api.post('/auth/login', { username, password });
  return response.data;
};

export const verifyAdminSession = async () => {
  const response = await api.get('/auth/me');
  return response.data;
};

export const checkHealth = async () => {
  const response = await api.get('/health');
  return response.data;
};

export const getDownloadUrl = (id, options = {}) => {
  const base = import.meta.env.VITE_API_URL || '/api';
  const params = new URLSearchParams();
  if (options.size !== undefined) {
    params.set('size', options.size);
  }
  if (options.height !== undefined && options.size !== 'original') {
    params.set('height', options.height);
  }
  if (options.fit) {
    params.set('fit', options.fit);
  }
  const query = params.toString() ? `?${params.toString()}` : '';
  return `${base}/products/${id}/download${query}`;
};

export const getImageUrl = (url) => {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('blob:') || url.startsWith('data:')) {
    return url;
  }
  const apiBase = import.meta.env.VITE_API_URL || '';
  if (apiBase) {
    const serverOrigin = apiBase.replace(/\/api\/?$/, '').replace(/\/+$/, '');
    return `${serverOrigin}${url.startsWith('/') ? '' : '/'}${url}`;
  }
  return url;
};

/**
 * Smaller version of a library image (server widths: 160, 400, 800, 1200) for grids and tables.
 * Images not served by the library's own image route are returned unchanged.
 */
export const getThumbUrl = (url, width) => {
  const full = getImageUrl(url);
  if (!/\/api\/products\/\d+\/image(\?|$)/.test(full)) return full;
  return `${full}${full.includes('?') ? '&' : '?'}w=${width}`;
};

export default api;
