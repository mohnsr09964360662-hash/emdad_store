// src/app/api/banners/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import { getBannersFromStore, addBannerToStore } from '@/lib/banners-store';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const showAll = searchParams.get('all') === 'true';

    const { banners, backend } = await getBannersFromStore(showAll);
    return jsonNoStore({ success: true, banners }, { backend });
  } catch (error) {
    console.error('[API /api/banners GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع البانرات' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const body = await request.json();
    const { title, image } = body;

    if (!title || !image) {
      return jsonNoStore(
        { success: false, message: 'يرجى تزويد عنوان البانر ومسار الصورة' },
        { status: 400 }
      );
    }

    const banner = await addBannerToStore(body);
    return jsonNoStore({ success: true, banner }, { status: 201 });
  } catch (error) {
    console.error('[API /api/banners POST error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل إضافة البانر الترويجي' },
      { status: 500 }
    );
  }
}
