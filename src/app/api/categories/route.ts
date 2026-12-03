// src/app/api/categories/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import { getCategoriesFromStore, addCategoryToStore } from '@/lib/categories-store';
import { getProductsWithMetaFromStore } from '@/lib/products-store';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [{ categories, backend }, { products }] = await Promise.all([
      getCategoriesFromStore(),
      getProductsWithMetaFromStore({ active: 'true' }),
    ]);

    const countMap = new Map<string, number>();
    for (const p of products) {
      const cid = p.categoryId || p.category?.id || '';
      const cslug = p.category?.slug || '';
      if (cid) countMap.set(cid, (countMap.get(cid) || 0) + 1);
      if (cslug && cslug !== cid) countMap.set(cslug, (countMap.get(cslug) || 0) + 1);
    }

    const enriched = categories.map((cat) => {
      const count = countMap.get(cat.id) ?? countMap.get(cat.slug) ?? 0;
      return {
        ...cat,
        productCount: count,
        _count: { products: count },
      };
    });

    return jsonNoStore({ success: true, categories: enriched }, { backend });
  } catch (error) {
    console.error('[API /api/categories GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع التصنيفات' },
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
    const { nameAr } = body;

    if (!nameAr || String(nameAr).trim().length < 2) {
      return jsonNoStore(
        { success: false, message: 'يرجى إدخال اسم التصنيف بالعربية' },
        { status: 400 }
      );
    }

    const category = await addCategoryToStore(body);
    return jsonNoStore({ success: true, category }, { status: 201 });
  } catch (error: any) {
    if (error?.message === 'DUPLICATE_SLUG') {
      return jsonNoStore(
        { success: false, message: 'المعرف اللطيف (Slug) مستخدم مسبقاً' },
        { status: 400 }
      );
    }
    console.error('[API /api/categories POST error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل إنشاء التصنيف الجديد' },
      { status: 500 }
    );
  }
}
