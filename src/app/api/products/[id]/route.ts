// src/app/api/products/[id]/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import {
  getProductByIdFromStore,
  updateProductInStore,
  deleteProductFromStore,
} from '@/lib/products-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params;
    const product = await getProductByIdFromStore(id);

    if (!product) {
      return jsonNoStore(
        { success: false, message: 'المنتج غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, product });
  } catch (error) {
    console.error('[API /api/products/[id] GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل جلب تفاصيل المنتج' },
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

    const updated = await updateProductInStore(id, body);

    if (!updated) {
      return jsonNoStore(
        { success: false, message: 'المنتج المراد تعديله غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, product: updated });
  } catch (error) {
    console.error('[API /api/products/[id] PUT error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل تحديث بيانات المنتج' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  return PUT(request, { params });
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
    const ok = await deleteProductFromStore(id);

    if (!ok) {
      return jsonNoStore(
        { success: false, message: 'المنتج المراد حذفه غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, message: 'تم حذف المنتج بنجاح' });
  } catch (error) {
    console.error('[API /api/products/[id] DELETE error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل حذف المنتج' },
      { status: 500 }
    );
  }
}
