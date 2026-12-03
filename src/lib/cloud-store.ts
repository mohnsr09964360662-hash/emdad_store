// src/lib/cloud-store.ts
// Unified persistent storage engine:
// Uses Netlify Blobs (with strong consistency) in production on Netlify,
// and cleanly falls back to local filesystem JSON storage in local dev.
import fs from 'fs';
import path from 'path';
import { getStore } from '@netlify/blobs';
import { NextResponse } from 'next/server';

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Netlify-CDN-Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Expires': '0',
};

export function jsonNoStore(data: unknown, init?: { status?: number; backend?: string }) {
  const res = NextResponse.json(data, { status: init?.status ?? 200 });
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.headers.set(k, v);
  }
  if (init?.backend) {
    res.headers.set('X-Emdad-Storage', init.backend);
  }
  return res;
}

const DATA_STORE_NAME = 'emdad-store';
const MEDIA_STORE_NAME = 'emdad-media';

function isMissingBlobsEnvError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as any).name || '';
  const msg = (err as any).message || '';
  return (
    name === 'MissingBlobsEnvironmentError' ||
    msg.includes('environment has not been configured to use Netlify Blobs')
  );
}

function isConsistencyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as any).name || '';
  const msg = (err as any).message || '';
  return name === 'BlobsConsistencyError' || msg.includes('uncachedEdgeURL');
}

function getNetlifyBlobStore(storeName: string, consistency: 'strong' | 'eventual' = 'strong') {
  try {
    return getStore({ name: storeName, consistency });
  } catch (err) {
    if (isMissingBlobsEnvError(err)) {
      const siteID = process.env.NETLIFY_SITE_ID || process.env.SITE_ID;
      const token = process.env.NETLIFY_API_TOKEN || process.env.NETLIFY_AUTH_TOKEN;
      if (siteID && token) {
        return getStore({ name: storeName, siteID, token, consistency });
      }
      return null;
    }
    throw err;
  }
}

function getLocalStoreDir(): string {
  const candidates = [
    path.join(process.cwd(), 'prisma', '.local-store'),
    path.join('/tmp', 'emdad_local_store'),
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.write_test');
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
      return dir;
    } catch {
      // Try next candidate
    }
  }
  return path.join('/tmp', 'emdad_local_store');
}

function safeKeyFilename(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export async function readCloudJson<T>(
  key: string
): Promise<{ data: T | null; backend: 'netlify-blobs' | 'local-fs' }> {
  // 1. Try Netlify Blobs first (with strong consistency, graceful fallback if uncachedEdgeURL absent)
  const strongStore = getNetlifyBlobStore(DATA_STORE_NAME, 'strong');
  if (strongStore) {
    try {
      const value = await strongStore.get(key, { type: 'json' });
      return { data: (value as T) ?? null, backend: 'netlify-blobs' };
    } catch (err) {
      if (isConsistencyError(err)) {
        const eventualStore = getNetlifyBlobStore(DATA_STORE_NAME, 'eventual');
        if (eventualStore) {
          const value = await eventualStore.get(key, { type: 'json' });
          return { data: (value as T) ?? null, backend: 'netlify-blobs' };
        }
      }
      if (!isMissingBlobsEnvError(err)) {
        console.error(`[CloudStore] Failed reading blob key "${key}":`, err);
        throw err;
      }
    }
  }

  // 2. Fallback to local filesystem store (for local npm run dev / tests)
  try {
    const filePath = path.join(getLocalStoreDir(), `${safeKeyFilename(key)}.json`);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      return { data: JSON.parse(raw) as T, backend: 'local-fs' };
    }
  } catch (err) {
    console.warn(`[CloudStore] Local JSON read warning for "${key}":`, err);
  }

  return { data: null, backend: 'local-fs' };
}

export async function writeCloudJson<T>(
  key: string,
  data: T,
  options?: { onlyIfNew?: boolean }
): Promise<'netlify-blobs' | 'local-fs'> {
  const store = getNetlifyBlobStore(DATA_STORE_NAME, 'strong');
  if (store) {
    try {
      await store.setJSON(
        key,
        data,
        options?.onlyIfNew ? { onlyIfNew: true } : undefined
      );
      return 'netlify-blobs';
    } catch (err) {
      if (!isMissingBlobsEnvError(err)) {
        console.error(`[CloudStore] Failed writing blob key "${key}":`, err);
        throw err;
      }
    }
  }

  // Fallback to local filesystem store
  const dir = getLocalStoreDir();
  const filePath = path.join(dir, `${safeKeyFilename(key)}.json`);
  if (options?.onlyIfNew && fs.existsSync(filePath)) {
    return 'local-fs';
  }
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }
  return 'local-fs';
}

export async function saveCloudMedia(
  filename: string,
  buffer: Buffer,
  contentType: string
): Promise<{ url: string; backend: 'netlify-blobs' | 'local-fs' | 'data-url' }> {
  const safeName = safeKeyFilename(filename);

  // 1. Store binary image in Netlify Blobs media store when available
  const mediaStore = getNetlifyBlobStore(MEDIA_STORE_NAME, 'strong');
  if (mediaStore) {
    try {
      const arrayBuf = buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength
      ) as ArrayBuffer;
      await mediaStore.set(safeName, arrayBuf, {
        metadata: { contentType },
      });
      return { url: `/api/media/${safeName}`, backend: 'netlify-blobs' };
    } catch (err) {
      if (!isMissingBlobsEnvError(err)) {
        console.error(`[CloudStore] Failed writing media "${safeName}":`, err);
        throw err;
      }
    }
  }

  // 2. Local filesystem fallback: save into local-store media directory and serve via /api/media/[key]
  // Note: Next.js production server does not serve files added to public/ after build time.
  try {
    const mediaDir = path.join(getLocalStoreDir(), 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, safeName), buffer);
    fs.writeFileSync(
      path.join(mediaDir, `${safeName}.meta.json`),
      JSON.stringify({ contentType }),
      'utf8'
    );
    return { url: `/api/media/${safeName}`, backend: 'local-fs' };
  } catch {
    const base64 = buffer.toString('base64');
    return { url: `data:${contentType};base64,${base64}`, backend: 'data-url' };
  }
}

export async function readCloudMedia(
  filename: string
): Promise<{ data: Uint8Array; contentType: string } | null> {
  const safeName = safeKeyFilename(filename);

  // 1. Try Netlify Blobs media store
  const strongMedia = getNetlifyBlobStore(MEDIA_STORE_NAME, 'strong');
  if (strongMedia) {
    try {
      const entry = await strongMedia.getWithMetadata(safeName, { type: 'arrayBuffer' });
      if (entry && entry.data) {
        return {
          data: new Uint8Array(entry.data),
          contentType: String(entry.metadata?.contentType || 'image/jpeg'),
        };
      }
    } catch (err) {
      if (isConsistencyError(err)) {
        const eventualMedia = getNetlifyBlobStore(MEDIA_STORE_NAME, 'eventual');
        if (eventualMedia) {
          const entry = await eventualMedia.getWithMetadata(safeName, { type: 'arrayBuffer' });
          if (entry && entry.data) {
            return {
              data: new Uint8Array(entry.data),
              contentType: String(entry.metadata?.contentType || 'image/jpeg'),
            };
          }
        }
      } else if (!isMissingBlobsEnvError(err)) {
        console.error(`[CloudStore] Failed reading media "${safeName}":`, err);
      }
    }
  }

  // 2. Fallback to local filesystem paths
  const publicPath = path.join(process.cwd(), 'public', 'images', 'uploads', safeName);
  if (fs.existsSync(publicPath)) {
    const buf = fs.readFileSync(publicPath);
    const ext = path.extname(safeName).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
        ? 'image/webp'
        : ext === '.svg'
        ? 'image/svg+xml'
        : 'image/jpeg';
    return { data: new Uint8Array(buf), contentType: mime };
  }

  try {
    const mediaDir = path.join(getLocalStoreDir(), 'media');
    const localMediaPath = path.join(mediaDir, safeName);
    if (fs.existsSync(localMediaPath)) {
      const buf = fs.readFileSync(localMediaPath);
      let contentType = 'image/jpeg';
      const metaPath = path.join(mediaDir, `${safeName}.meta.json`);
      if (fs.existsSync(metaPath)) {
        try {
          contentType = JSON.parse(fs.readFileSync(metaPath, 'utf8')).contentType || contentType;
        } catch {
          // ignore
        }
      }
      return { data: new Uint8Array(buf), contentType };
    }
  } catch {
    // ignore
  }

  return null;
}
