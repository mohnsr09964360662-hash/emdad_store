// src/app/api/orders/[id]/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import { getOrderByIdFromStore, updateOrderStatusInStore } from '@/lib/orders-store';

export const dynamic = 'force-dynamic';

const ALLOWED_STATUSES = ['NEW', 'PROCESSING', 'COMPLETED', 'CANCELLED'] as const;

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const { id } = params;
    const order = await getOrderByIdFromStore(id);

    if (!order) {
      return jsonNoStore(
        { success: false, message: 'الطلب غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, order });
  } catch (error) {
    console.error('[API /api/orders/[id] GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع بيانات الطلب' },
      { status: 500 }
    );
  }
}

export async function PATCH(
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
    const { status } = body;

    if (!status || !ALLOWED_STATUSES.includes(status)) {
      return jsonNoStore(
        {
          success: false,
          message: `حالة الطلب غير صالحة. الحالات المسموحة: ${ALLOWED_STATUSES.join(', ')}`,
        },
        { status: 400 }
      );
    }

    const order = await updateOrderStatusInStore(id, status);
    if (!order) {
      return jsonNoStore(
        { success: false, message: 'الطلب غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, order });
  } catch (error) {
    console.error('[API /api/orders/[id] PATCH error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل تحديث حالة الطلب' },
      { status: 500 }
    );
  }
}
