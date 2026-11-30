# المرحلة 2 — دليل تشغيل تجربة Workers AI (جاهز، متوقف عند تسجيل الدخول)

الحالة (2026-12-01): كل شيء جاهز ومختبر محليًا. **لم يُنشأ أي شيء على Cloudflare** لأن جلسة Wrangler منتهية
(«Not logged in. Your auth token has expired…»). التجديد يحتاج دخولًا تفاعليًا من صاحب الحساب — لا يُطلب أي مفتاح في المحادثة.

## ما هو جاهز
| الجزء | الملف | محليًا |
|---|---|---|
| Worker التجربة (مصادقة Bearer سرية بمقارنة ثابتة الزمن، بلا CORS، سقف 100/يوم مقيّد بالكود، 10/دقيقة، إزالة بيانات شخصية، `validatePlan` على جواب النموذج، لا Cache ولا تخزين لأي رسالة) | `workers/assistant-ai-trial/` | 14/14 (`test/trial.test.mjs`) |
| **الحصة: Durable Object واحد بتخزين SQLite** (`TrialQuota`): الحجز معاملة واحدة متزامنة (`transactionSync`) قبل استدعاء النموذج؛ أي خطأ تخزين/اتصال ⇒ 503 بلا استدعاء. **KV غير مستخدم** (غير ذري ومتأخر الاتساق: أثبتنا محليًا أن 150 طلبًا متزامنًا مرّت كلها مع KV). SQLite DO متاح في الخطة المجانية، وعند تجاوز حدوده يرجع خطأ لا فاتورة | `src/index.js` + `wrangler.toml` | 8/8 على workerd الحقيقي محليًا (`test/runtime.miniflare.mjs`) |
| مزوّد حقيقي (يزيل البيانات قبل الإرسال، يسجّل التوكنات والزمن والرفض) — للمُشغّل المحلي فقط، غير موصول بالموقع | `src/services/assistant/understandingRemote.ts` | عبر `--mock-worker` |
| إزالة البيانات الحساسة (هواتف، هويات، IBAN، إيميلات، عناوين، أسماء بعد كلمات مثل «اسمي/معك/على اسم/I'm») — **أفضل جهد بالأنماط، ليست مضمونة 100%** (اسم بلا كلمة قبله أو رقم مكتوب بالحروف لا يُكتشف) ⇒ رسائل اصطناعية فقط | `redactForModel` في `understanding.ts` | `tests/unit/assistantRedaction.test.mjs` 8/8 مع اختبار للحدود |
| المُقارِن (المحلي / القواعد / كل نموذج، 84 + 30 سؤالًا جديدًا) | `tests/ai-eval/compare.mjs` | يعمل |

## الخطوات (بالترتيب، كل خطوة على Cloudflare تتوقف إن ظهر دفع أو إعداد غير مشمول)
1. **صاحب الحساب** في طرفية على جهازه:
   `cd C:\Users\GA\Downloads\anta-store-fixed-step1-patched\anta-store-fixed-step1\workers\order-worker` ثم `npx wrangler login`
   (الملف الشخصي النشط `dairsharaf-owner`). لا تلصق أي توكن في المحادثة.
2. تحقق قراءة فقط: `wrangler whoami` (اسم الحساب)، نوع الخطة، و`wrangler ai models --json` للتأكد أن النموذجين
   `@cf/meta/llama-4-scout-17b-16e-instruct` و`@cf/google/gemma-4-26b-a4b-it` متاحان للحساب ضمن الحصة المجانية (10,000 Neuron/يوم).
   إذا كان أي منهما يتطلب خطة مدفوعة أو اشتراكًا ← **توقف وإبلاغ**.
3. لا يوجد إنشاء KV. الـ Durable Object يُنشأ مع النشر من `[[migrations]] new_sqlite_classes` في `wrangler.toml`.
   إن طلب Wrangler خطة مدفوعة للـ Durable Objects ← **توقف وإبلاغ** (المتوقع: SQLite DO مجاني).
4. توكن عشوائي 64 حرفًا يُولَّد محليًا في ملف خارج المستودع ولا يُطبع، ثم `wrangler secret put TRIAL_TOKEN` من stdin.
5. `wrangler deploy` من `workers/assistant-ai-trial/` ← عنوان workers.dev فقط (لا دومين، لا Routes، لا ربط بـ Worker الطلبات).
   (كل نشر يحتاج موافقة منفصلة من صاحب الحساب.)
6. فحص: بدون توكن ← 401؛ `/ai/status` بالتوكن ← used 0 / limit 100؛ طلب واحد.
7. المقارنة: `TRIAL_URL=… TRIAL_TOKEN_FILE=… node tests/ai-eval/compare.mjs --max-model-calls 45`
   - التقدير: ~32 استدعاء نموذج لكل نموذج (19 من الـ84 + ~13 من الـ30؛ البقية تُجاب محليًا) ⇒ ~64 من 100.
   - Neurons تقديرية: scout ~24/طلب، gemma ~9/طلب ⇒ ~1,100 من 10,000 المجانية.
   - إن لزم أكثر من 100: دفعة ثانية في يوم لاحق، **بدون رفع السقف**.
8. الرجوع/الإزالة: `wrangler delete --name anta-assistant-ai-trial` (يحذف الـ Worker وعدّاد الحصة معه). الموقع لا يتأثر في أي حالة (غير موصول).

## ما لا يتم في هذه المرحلة
لا ربط للمساعد الحقيقي بأي نموذج، لا تعديل على dairsharaf.com أو Firebase أو Worker الطلبات، لا بيانات زبائن.
