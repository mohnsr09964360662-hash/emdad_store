// src/lib/cloud-store.ts
// Unified persistent storage engine:
// Uses Netlify Blobs in production with native node:https transport (bypassing Next.js 14
// fetch patching) and strict timeouts so functions can never stall into a 502 timeout.
// Falls back cleanly to local filesystem storage in local dev.
import fs from 'fs';
import path from 'path';
import http from 'http';
import https from 'https';
import { getStore } from '@netlify/blobs';
import { NextResponse } from 'next/server';

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Netlify-CDN-Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Expires': '0',
};

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.NETLIFY ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.VERCEL ||
      process.env.LAMBDA_TASK_ROOT
  );
}

export function jsonNoStore(
  data: unknown,
  init?: { status?: number; backend?: string; note?: string }
) {
  const res = NextResponse.json(data, { status: init?.status ?? 200 });
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    res.headers.set(k, v);
  }
  if (init?.backend) {
    res.headers.set('X-Emdad-Storage', init.backend);
  }
  if (init?.note) {
    res.headers.set('X-Emdad-Storage-Note', init.note.slice(0, 120));
  }
  return res;
}

const DATA_STORE_NAME = 'emdad-store';
const MEDIA_STORE_NAME = 'emdad-media';

let lastCloudDiagnostic: string | null = null;
let preferEventualUntil = 0;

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

function formatErr(err: unknown): string {
  if (!err) return 'Unknown error';
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

async function normalizeFetchBody(body: any): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (typeof body.arrayBuffer === 'function') {
    const ab = await body.arrayBuffer();
    return Buffer.from(ab);
  }
  return Buffer.from(String(body), 'utf8');
}

function normalizeHeaders(headersInit: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (typeof headersInit.forEach === 'function') {
    headersInit.forEach((v: string, k: string) => {
      out[k.toLowerCase()] = v;
    });
  } else if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) {
      out[String(k).toLowerCase()] = String(v);
    }
  } else if (typeof headersInit === 'object') {
    for (const [k, v] of Object.entries(headersInit)) {
      if (v !== undefined) out[k.toLowerCase()] = String(v);
    }
  }
  return out;
}

function doNodeHttpRequest(
  urlStr: string,
  method: string,
  headers: Record<string, string>,
  bodyBuf: Buffer | undefined,
  timeoutMs: number,
  redirectsLeft = 2
): Promise<Response> {
  return new Promise((resolve, reject) => {
    let urlObj: URL;
    try {
      urlObj = new URL(urlStr);
    } catch (e) {
      reject(e);
      return;
    }

    const isHttps = urlObj.protocol === 'https:';
    const transport = isHttps ? https : http;
    const reqHeaders = { ...headers };
    if (bodyBuf !== undefined && !reqHeaders['content-length']) {
      reqHeaders['content-length'] = String(bodyBuf.byteLength);
    }

    const req = transport.request(
      urlObj,
      {
        method: method.toUpperCase(),
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 500;
        const location = res.headers.location;
        if (
          redirectsLeft > 0 &&
          [301, 302, 307, 308].includes(status) &&
          typeof location === 'string'
        ) {
          res.resume();
          const nextUrl = new URL(location, urlObj).toString();
          doNodeHttpRequest(
            nextUrl,
            method,
            headers,
            bodyBuf,
            timeoutMs,
            redirectsLeft - 1
          )
            .then(resolve)
            .catch(reject);
          return;
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) resHeaders.append(k, item);
            } else if (typeof v === 'string') {
              resHeaders.set(k, v);
            }
          }
          const nullBodyStatus = status === 204 || status === 304 || method.toUpperCase() === 'HEAD';
          const responseBody = nullBodyStatus ? null : new Uint8Array(buf);
          resolve(
            new Response(responseBody, {
              status,
              statusText: res.statusMessage || '',
              headers: resHeaders,
            })
          );
        });
        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`BLOB_SOCKET_TIMEOUT (${timeoutMs}ms) to ${urlObj.host}`));
    });
    req.on('error', reject);

    if (bodyBuf !== undefined) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

// Custom fetch bypassing Next.js 14 globalThis.fetch patching and capping request latency
function createDeadlineFetch(totalBudgetMs = 4500): typeof globalThis.fetch {
  const startedAt = Date.now();
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const remaining = totalBudgetMs - (Date.now() - startedAt);
    if (remaining <= 200) {
      throw new Error(`BLOB_BUDGET_EXCEEDED (${totalBudgetMs}ms)`);
    }
    const reqUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
    const method = init?.method || (input instanceof Request ? input.method : 'GET');
    const headers = normalizeHeaders(
      init?.headers || (input instanceof Request ? input.headers : undefined)
    );
    const bodyBuf = await normalizeFetchBody(init?.body);
    return doNodeHttpRequest(reqUrl, method, headers, bodyBuf, Math.min(remaining, 3500));
  }) as typeof globalThis.fetch;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`BLOB_OP_TIMEOUT: ${label} exceeded ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getNetlifyBlobStore(
  storeName: string,
  consistency: 'strong' | 'eventual' = 'strong',
  budgetMs = 4500
) {
  const customFetch = createDeadlineFetch(budgetMs);
  try {
    return getStore({ name: storeName, consistency, fetch: customFetch });
  } catch (err) {
    if (isMissingBlobsEnvError(err)) {
      const siteID = process.env.NETLIFY_SITE_ID || process.env.SITE_ID;
      const token = process.env.NETLIFY_API_TOKEN || process.env.NETLIFY_AUTH_TOKEN;
      if (siteID && token) {
        return getStore({
          name: storeName,
          siteID,
          token,
          consistency,
          fetch: customFetch,
        });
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

async function runWithConsistencyFallback<T>(
  storeName: string,
  opName: string,
  runner: (store: ReturnType<typeof getStore>) => Promise<T>
): Promise<{ result: T; mode: 'strong' | 'eventual' } | null> {
  const skipStrong = Date.now() < preferEventualUntil;

  if (!skipStrong) {
    const strongStore = getNetlifyBlobStore(storeName, 'strong', 2200);
    if (!strongStore) return null;

    try {
      const result = await withTimeout(runner(strongStore), 2500, `${opName}:strong`);
      return { result, mode: 'strong' };
    } catch (strongErr) {
      const errMsg = formatErr(strongErr);
      lastCloudDiagnostic = `strong failed (${errMsg})`;
      if (isMissingBlobsEnvError(strongErr)) return null;
      // Avoid wasting 2.5s on strong for the next 5 minutes on this instance
      preferEventualUntil = Date.now() + 5 * 60 * 1000;
    }
  }

  const eventualStore = getNetlifyBlobStore(storeName, 'eventual', 3200);
  if (!eventualStore) return null;

  try {
    const result = await withTimeout(runner(eventualStore), 3500, `${opName}:eventual`);
    return { result, mode: 'eventual' };
  } catch (eventualErr) {
    lastCloudDiagnostic = `${lastCloudDiagnostic || ''} | eventual(${formatErr(eventualErr)})`;
    throw eventualErr;
  }
}

export async function readCloudJson<T>(
  key: string
): Promise<{ data: T | null; backend: 'netlify-blobs' | 'local-fs'; note?: string }> {
  try {
    const res = await runWithConsistencyFallback(DATA_STORE_NAME, `get:${key}`, (store) =>
      store.get(key, { type: 'json' })
    );
    if (res) {
      return {
        data: (res.result as T) ?? null,
        backend: 'netlify-blobs',
        note: res.mode,
      };
    }
  } catch (err) {
    const msg = formatErr(err);
    lastCloudDiagnostic = msg;
    console.error(`[CloudStore] Blob read failed for "${key}":`, msg);
    // Allow fallback to local /tmp cache or seed on read so storefront doesn't crash
  }

  try {
    const filePath = path.join(getLocalStoreDir(), `${safeKeyFilename(key)}.json`);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      return {
        data: JSON.parse(raw) as T,
        backend: 'local-fs',
        note: lastCloudDiagnostic || undefined,
      };
    }
  } catch (err) {
    console.warn(`[CloudStore] Local JSON read warning for "${key}":`, err);
  }

  return { data: null, backend: 'local-fs', note: lastCloudDiagnostic || undefined };
}

export async function writeCloudJson<T>(
  key: string,
  data: T,
  options?: { onlyIfNew?: boolean }
): Promise<'netlify-blobs' | 'local-fs'> {
  let blobError: unknown = null;
  try {
    const res = await runWithConsistencyFallback(DATA_STORE_NAME, `setJSON:${key}`, (store) =>
      store.setJSON(key, data, options?.onlyIfNew ? { onlyIfNew: true } : undefined)
    );
    if (res) {
      // Mirror to local tmp best-effort for same-instance speed
      try {
        const dir = getLocalStoreDir();
        fs.writeFileSync(
          path.join(dir, `${safeKeyFilename(key)}.json`),
          JSON.stringify(data, null, 2),
          'utf8'
        );
      } catch {
        // ignore
      }
      return 'netlify-blobs';
    }
  } catch (err) {
    blobError = err;
    lastCloudDiagnostic = formatErr(err);
    console.error(`[CloudStore] Blob write failed for "${key}":`, lastCloudDiagnostic);
  }

  // If on Netlify cloud production AND Blobs itself threw an error on a write (non-seed), surface clear error
  if (blobError && !options?.onlyIfNew) {
    throw new Error(`فشل المزامنة مع السحابة (${formatErr(blobError)})`);
  }

  // Local filesystem store (for local dev or initial seed fallback)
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

  let blobError: unknown = null;
  try {
    const arrayBuf = buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength
    ) as ArrayBuffer;
    const res = await runWithConsistencyFallback(MEDIA_STORE_NAME, `setMedia:${safeName}`, (store) =>
      store.set(safeName, arrayBuf, { metadata: { contentType } })
    );
    if (res) {
      return { url: `/api/media/${safeName}`, backend: 'netlify-blobs' };
    }
  } catch (err) {
    blobError = err;
    lastCloudDiagnostic = formatErr(err);
    console.error(`[CloudStore] Media write failed for "${safeName}":`, lastCloudDiagnostic);
  }

  // If cloud media upload failed on serverless, fall back cleanly to compact base64 Data URL
  // (since client compressed image to ~80-150 KB) so image still displays on EVERY device!
  if (blobError || isServerlessRuntime()) {
    const base64 = buffer.toString('base64');
    return { url: `data:${contentType};base64,${base64}`, backend: 'data-url' };
  }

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

  try {
    const res = await runWithConsistencyFallback(MEDIA_STORE_NAME, `getMedia:${safeName}`, (store) =>
      store.getWithMetadata(safeName, { type: 'arrayBuffer' })
    );
    if (res && res.result && (res.result as any).data) {
      const entry = res.result as any;
      return {
        data: new Uint8Array(entry.data),
        contentType: String(entry.metadata?.contentType || 'image/jpeg'),
      };
    }
  } catch (err) {
    if (!isMissingBlobsEnvError(err)) {
      console.error(`[CloudStore] Failed reading media "${safeName}":`, formatErr(err));
    }
  }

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

export async function getCloudDiagnostics() {
  const g = globalThis as any;
  const rawCtx =
    g.netlifyBlobsContext ||
    g.Netlify?.env?.get?.('NETLIFY_BLOBS_CONTEXT') ||
    process.env.NETLIFY_BLOBS_CONTEXT;

  let ctxShape: Record<string, unknown> = { present: Boolean(rawCtx) };
  if (typeof rawCtx === 'string' && rawCtx.length > 0) {
    try {
      const parsed = JSON.parse(Buffer.from(rawCtx, 'base64').toString('utf8'));
      ctxShape = {
        present: true,
        hasSiteId: Boolean(parsed.siteID),
        hasToken: Boolean(parsed.token),
        edgeHost: parsed.edgeURL ? new URL(parsed.edgeURL).host : null,
        uncachedEdgeHost: parsed.uncachedEdgeURL ? new URL(parsed.uncachedEdgeURL).host : null,
        apiHost: parsed.apiURL ? new URL(parsed.apiURL).host : null,
        primaryRegion: parsed.primaryRegion || null,
        deployID: Boolean(parsed.deployID),
      };
    } catch {
      ctxShape = { present: true, parseError: true };
    }
  }

  const probe: Record<string, unknown> = {};
  const t0 = Date.now();
  try {
    const res = await runWithConsistencyFallback(DATA_STORE_NAME, 'health:probe', (store) =>
      store.get('health_probe_key', { type: 'text' })
    );
    probe.ok = Boolean(res);
    probe.mode = res?.mode || 'no-blobs-env';
    probe.elapsedMs = Date.now() - t0;
  } catch (err) {
    probe.ok = false;
    probe.error = formatErr(err);
    probe.elapsedMs = Date.now() - t0;
  }

  return {
    nodeVersion: process.version,
    serverless: isServerlessRuntime(),
    context: ctxShape,
    probe,
    lastCloudDiagnostic,
  };
}
