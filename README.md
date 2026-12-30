# AetherForm 3D

مساحة عمل ثلاثية الأبعاد مبنية باستخدام React وThree.js.

## التشغيل

```sh
npm install
npm run dev
```

## البناء والتحقق

```sh
npm run build
npm test
npm run preview
```

ينشئ `npm run build` ملفات الموقع الجاهزة للنشر داخل `dist/`.

تُحفظ التعديلات تلقائياً بعد توقف قصير عن العمل، ويمكن أيضاً استخدام زر **حفظ** للحفظ الفوري. يخزن المشروع محلياً في المتصفح ويعيد فتح آخر نسخة محفوظة عند تشغيل الاستوديو مجدداً.
تُحفظ الشبكات والعظام والأوزان ولقطات الحركة مع المشروع.

## النشر على GitHub Pages

من إعدادات المستودع، غيّر **Settings → Pages → Build and deployment → Source** إلى **GitHub Actions**. بعدها ينشر ملف `.github/workflows/deploy.yml` الموقع تلقائياً عند كل تحديث لفرع `main`.
