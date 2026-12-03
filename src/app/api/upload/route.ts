// src/app/api/upload/route.ts
import { NextRequest } from 'next/server';
import path from 'path';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore, saveCloudMedia } from '@/lib/cloud-store';

export const dynamic = 'force-dynamic';

const ALLOWED_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
];

const MAX_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB before server limit

export async function POST(request: NextRequest) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return jsonNoStore(
        { success: false, message: 'لم يتم إرسال أي ملف للرفع' },
        { status: 400 }
      );
    }

    if (!ALLOWED_MIME_TYPES.includes(file.type)) {
      return jsonNoStore(
        {
          success: false,
          message: 'نوع الملف غير مدعوم. الأنواع المدعومة: PNG, JPG, WEBP, SVG',
        },
        { status: 400 }
      );
    }

    if (file.size > MAX_SIZE_BYTES) {
      return jsonNoStore(
        {
          success: false,
          message: 'حجم الصورة كبير جداً. يرجى اختيار صورة أصغر من 8 ميغابايت',
        },
        { status: 400 }
      );
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    let ext = '.jpg';
    if (file.type === 'image/png') ext = '.png';
    else if (file.type === 'image/webp') ext = '.webp';
    else if (file.type === 'image/svg+xml') ext = '.svg';
    else if (file.name && file.name.includes('.')) {
      const parsedExt = path.extname(file.name).toLowerCase();
      if (['.png', '.jpg', '.jpeg', '.webp', '.svg'].includes(parsedExt)) {
        ext = parsedExt;
      }
    }

    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const filename = `emdad_${Date.now()}_${randomSuffix}${ext}`;

    const { url, backend } = await saveCloudMedia(filename, buffer, file.type);

    return jsonNoStore(
      {
        success: true,
        url,
        size: file.size,
        mimeType: file.type,
        storage: backend,
      },
      { status: 201, backend }
    );
  } catch (error) {
    console.error('[API /api/upload error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل حفظ الملف على الخادم' },
      { status: 500 }
    );
  }
}
