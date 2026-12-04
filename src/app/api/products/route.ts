// src/app/api/products/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import {
  getProductsWithMetaFromStore,
  addProductToStore,
} from '@/lib/products-store';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const category = searchParams.get('category');
    const search = searchParams.get('search');
    const sort = searchParams.get('sort');
    const active = searchParams.get('active');

    const { products, backend } = await getProductsWithMetaFromStore({
      category,
      search,
      sort,
      active,
    });

    return jsonNoStore(
      {
        success: true,
        products,
        total: products.length,
        storage: backend,
      },
      { backend }
    );
  } catch (error) {
    console.error('[API /api/products GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع قائمة المنتجات' },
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
    const { nameAr, price, categoryId } = body;

    if (!nameAr || String(nameAr).trim().length < 2) {
      return jsonNoStore(
        { success: false, message: 'يرجى إدخال اسم المنتج باللغة العربية' },
        { status: 400 }
      );
    }

    if (!price || Number(price) <= 0) {
      return jsonNoStore(
        { success: false, message: 'يرجى إدخال سعر صالح للمنتج بالليرة السورية' },
        { status: 400 }
      );
    }

    if (!categoryId) {
      return jsonNoStore(
        { success: false, message: 'يرجى تحديد تصنيف المنتج' },
        { status: 400 }
      );
    }

    const createdProduct = await addProductToStore(body);

    return jsonNoStore(
      { success: true, product: createdProduct },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('[API /api/products POST error]', error);
    const detail =
      typeof error?.message === 'string' && error.message.startsWith('فشل المزامنة')
        ? error.message
        : 'فشل إنشاء المنتج على الخادم السحابي';
    return jsonNoStore(
      { success: false, message: detail },
      { status: 500 }
    );
  }
}
