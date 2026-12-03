// src/app/api/banners/[id]/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import {
  getBannerByIdFromStore,
  updateBannerInStore,
  deleteBannerFromStore,
} from '@/lib/banners-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params;
    const banner = await getBannerByIdFromStore(id);

    if (!banner) {
      return jsonNoStore(
        { success: false, message: 'البانر غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, banner });
  } catch (error) {
    console.error('[API /api/banners/[id] GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع بيانات البانر' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const { id } = params;
    const body = await request.json();

    const banner = await updateBannerInStore(id, body);
    if (!banner) {
      return jsonNoStore(
        { success: false, message: 'البانر المراد تعديله غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, banner });
  } catch (error) {
    console.error('[API /api/banners/[id] PUT error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل تحديث بيانات البانر' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const { id } = params;
    const ok = await deleteBannerFromStore(id);
    if (!ok) {
      return jsonNoStore(
        { success: false, message: 'البانر المراد حذفه غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, message: 'تم حذف البانر بنجاح' });
  } catch (error) {
    console.error('[API /api/banners/[id] DELETE error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل حذف البانر' },
      { status: 500 }
    );
  }
}
