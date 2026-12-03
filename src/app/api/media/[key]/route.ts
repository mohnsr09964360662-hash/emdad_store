// src/app/api/media/[key]/route.ts
import { NextRequest } from 'next/server';
import { readCloudMedia } from '@/lib/cloud-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { key: string } }
) {
  try {
    const key = params.key;
    if (!key || key.includes('..') || key.includes('/')) {
      return new Response('Invalid media key', { status: 400 });
    }

    const media = await readCloudMedia(key);
    if (!media) {
      return new Response('Media not found', { status: 404 });
    }

    const blob = new Blob([new Uint8Array(media.data)], { type: media.contentType });
    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': media.contentType,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('[API /api/media/[key] GET error]', error);
    return new Response('Failed to load media', { status: 500 });
  }
}
