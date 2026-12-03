// src/app/api/orders/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { validateSyrianPhone, generateOrderReference } from '@/lib/whatsapp';
import { SYRIAN_GOVERNORATES } from '@/types/cart';
import { jsonNoStore } from '@/lib/cloud-store';
import { addOrderToStore, getOrdersFromStore } from '@/lib/orders-store';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      customerName,
      customerPhone,
      governorate,
      clinicAddress,
      notes,
      items,
      clientReferenceCode,
    } = body;

    if (!customerName || typeof customerName !== 'string' || customerName.trim().length < 3) {
      return jsonNoStore(
        { success: false, message: 'يرجى إدخال اسم الطبيب أو العيادة (3 أحرف على الأقل)' },
        { status: 400 }
      );
    }

    if (!customerPhone || !validateSyrianPhone(customerPhone)) {
      return jsonNoStore(
        {
          success: false,
          message: 'رقم الموبايل السوري غير صالح. يرجى إدخال 10 أرقام تبدأ بـ 09 أو بالرمز الدولي +9639',
        },
        { status: 400 }
      );
    }

    if (!governorate || !SYRIAN_GOVERNORATES.includes(governorate as any)) {
      return jsonNoStore(
        { success: false, message: 'يرجى تحديد إحدى المحافظات السورية الـ 14 المعتمدة' },
        { status: 400 }
      );
    }

    if (!clinicAddress || typeof clinicAddress !== 'string' || clinicAddress.trim().length < 5) {
      return jsonNoStore(
        { success: false, message: 'يرجى إدخال تفاصيل عنوان العيادة بدقة (5 أحرف على الأقل)' },
        { status: 400 }
      );
    }

    if (!Array.isArray(items) || items.length === 0) {
      return jsonNoStore(
        { success: false, message: 'سلة المشتريات فارغة، لا يمكن تسجيل طلب فارغ' },
        { status: 400 }
      );
    }

    let subtotal = 0;
    const sanitizedItems = items.map((item: any) => {
      const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
      const unitPrice = Math.round(Number(item.price) || 0);
      const totalPrice = quantity * unitPrice;
      subtotal += totalPrice;

      return {
        id: item.id || `item-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        productId: item.productId || item.id || null,
        productName: String(item.name || 'مستلزم طبي'),
        productSku: String(item.sku || 'N/A'),
        unitPrice,
        quantity,
        totalPrice,
      };
    });

    const referenceCode =
      clientReferenceCode && /^EMD-/.test(clientReferenceCode)
        ? String(clientReferenceCode).trim()
        : generateOrderReference();

    const finalOrder = await addOrderToStore({
      referenceCode,
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      governorate: governorate.trim(),
      clinicAddress: clinicAddress.trim(),
      notes: notes?.trim() || null,
      subtotal,
      items: sanitizedItems,
    });

    return jsonNoStore(
      {
        success: true,
        order: {
          id: finalOrder.id,
          referenceCode: finalOrder.referenceCode,
          customerName: finalOrder.customerName,
          customerPhone: finalOrder.customerPhone,
          governorate: finalOrder.governorate,
          clinicAddress: finalOrder.clinicAddress,
          notes: finalOrder.notes,
          subtotal: finalOrder.subtotal,
          status: finalOrder.status,
          createdAt: finalOrder.createdAt,
          items: finalOrder.items,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('[API /api/orders POST fatal error]', error);
    return jsonNoStore(
      { success: false, message: 'حدث خطأ في الخادم أثناء حفظ الطلب' },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const search = searchParams.get('search');

    const { orders, backend } = await getOrdersFromStore({ status, search });

    return jsonNoStore(
      {
        success: true,
        orders,
        total: orders.length,
      },
      { backend }
    );
  } catch (error) {
    console.error('[API /api/orders GET fatal error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع قائمة الطلبات' },
      { status: 500 }
    );
  }
}
