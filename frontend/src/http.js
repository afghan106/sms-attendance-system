// Tiny API helper. The backend runs on the same PC (or school
// network) on port 5050 - using the page's hostname means the
// app also opens from other PCs/phones on the same Wi-Fi.
const API = `http://${window.location.hostname}:5050`;

let token = localStorage.getItem('sms-token') || '';
export const getToken = () => token;
export const setToken = (t) => {
  token = t || '';
  if (t) localStorage.setItem('sms-token', t);
  else localStorage.removeItem('sms-token');
};

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  get: (path) => call('GET', path),
  post: (path, body) => call('POST', path, body || {}),
  put: (path, body) => call('PUT', path, body || {}),
  del: (path) => call('DELETE', path),
};

export const todayISO = () => {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const thisMonth = () => todayISO().slice(0, 7);

// Student photos are served by the backend from the data folder.
export const photoUrl = (photo) => (photo ? `${API}/uploads/${photo}` : '');

// Full backend URL for a path (used by downloads that need the
// auth header, e.g. the Excel report).
export const apiUrl = (path) => API + path;

// Read a picked photo file and SHRINK it before upload: draw it
// to a canvas at most `maxSize` px on the long side and export
// JPEG. Phone photos are often 5-15 MB - sent as base64 JSON
// they overflow the backend body limit and the whole save used
// to fail with a plain "Server error" (the student-update bug).
// Downscaling also normalizes odd formats the browser can
// decode (PNG/WebP/HEIC-in-Safari) to plain JPEG. Rejects when
// the browser cannot decode the file at all.
export function fileToDownscaledDataUrl(file, maxSize = 900) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSize / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch (e) {
        URL.revokeObjectURL(url);
        reject(e);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('PHOTO_UNREADABLE'));
    };
    img.src = url;
  });
}
