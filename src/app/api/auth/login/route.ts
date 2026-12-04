// src/app/api/auth/login/route.ts
import { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { verifyPassword, signAdminToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { isServerlessRuntime, jsonNoStore } from '@/lib/cloud-store';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { email, password } = body;

    if (!email || !password) {
      return jsonNoStore(
        { success: false, message: 'يرجى إدخال اسم المستخدم وكلمة المرور' },
        { status: 400 }
      );
    }

    const cleanEmail = String(email).toLowerCase().trim();
    const defaultAdminEmail = (process.env.ADMIN_EMAIL || 'admin@emdad-dental.com').toLowerCase().trim();
    const defaultAdminPassword = process.env.ADMIN_DEFAULT_PASSWORD || 'admin123';

    let isMatch = false;
    let adminPayload = null;

    // 1. Fast path: Bahaa credentials (avoids unnecessary Prisma cold-start SQLite spin-up)
    const isBahaaUser =
      cleanEmail === 'bahaa110968' ||
      cleanEmail === 'bahaa110968@gmail.com' ||
      cleanEmail === 'bahaa';
    const isBahaaPass = password === '0968514260';

    if (isBahaaUser && isBahaaPass) {
      isMatch = true;
      adminPayload = {
        sub: 'bahaa-root-admin',
        email: 'Bahaa110968',
        name: 'بهاء (Bahaa)',
        role: 'ADMIN',
      };
    }

    // 2. Fast path: Default admin env credentials
    if (!isMatch && cleanEmail === defaultAdminEmail && password === defaultAdminPassword) {
      isMatch = true;
      adminPayload = {
        sub: 'admin-root-id',
        email: defaultAdminEmail,
        name: 'مدير المتجر',
        role: 'ADMIN',
      };
    }

    // 3. Fallback: DB AdminUser table (local dev or custom DB admins)
    if (!isMatch && !isServerlessRuntime()) {
      try {
        const admin = await prisma.adminUser.findUnique({
          where: { email: cleanEmail },
        });
        if (admin) {
          const ok = await verifyPassword(password, admin.passwordHash);
          if (ok) {
            isMatch = true;
            adminPayload = {
              sub: admin.id,
              email: admin.email,
              name: admin.name,
              role: admin.role,
            };
          }
        }
      } catch (dbErr) {
        console.warn('[API /api/auth/login] DB lookup notice:', dbErr);
      }
    }

    if (!isMatch || !adminPayload) {
      return jsonNoStore(
        { success: false, message: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' },
        { status: 401 }
      );
    }

    const token = await signAdminToken(adminPayload);

    const response = jsonNoStore({
      success: true,
      user: {
        id: adminPayload.sub,
        email: adminPayload.email,
        name: adminPayload.name,
        role: adminPayload.role,
      },
    });

    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    return response;
  } catch (error) {
    console.error('[API /api/auth/login fatal error]', error);
    return jsonNoStore(
      { success: false, message: 'حدث خطأ في الخادم أثناء تسجيل الدخول' },
      { status: 500 }
    );
  }
}
