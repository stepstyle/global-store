// Multi-turn delivery context (owner's review 2026-11-30): a delivery follow-up continues the dossier / printing service
// in focus — its details + the destination go into ONE WhatsApp message — and never uses the store's product-delivery
// fees or times. Only an explicit store-order question, or a product in focus, uses the store policy.
//   node --test tests/unit/assistantDeliveryContext.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleMessage, newSession, detectDestination, norm } from '../../src/services/assistant/conversation.ts';
import { DEFAULT_KNOWLEDGE } from '../../src/services/assistant/knowledge.ts';
import { planLocally } from '../../src/services/assistant/localPlanner.ts';

const PRODUCTS = JSON.parse(readFileSync(new URL('../../public/catalog-snapshot.json', import.meta.url), 'utf8')).products;
const BASE = { products: PRODUCTS, knowledge: DEFAULT_KNOWLEDGE, ages: {}, now: new Date(Date.UTC(2026, 11, 7, 7)) };
const ENGINES = { 'with local planner': { ...BASE, localPlanner: planLocally }, 'old engine only': BASE };
const chat = async (msgs, ctx) => { let s = newSession(); const out = []; for (const m of msgs) { const r = await handleMessage(s, m, ctx); s = r.session; out.push({ ...r.reply, session: s }); } return out; };
const wa = (r) => r.actions.filter((a) => a.kind === 'whatsapp').map((a) => decodeURIComponent(a.href.split('text=')[1] || '')).join('\n');
const STORE_POLICY = /طلبات المتجر|داخل عمّان من|خارج عمّان \d|خلال 48 ساعة|دينار/;
const DOSSIER_DETAILS = /المادة: رياضيات[\s\S]*الصف: توجيهي[\s\S]*الفصل: الفصل الأول/;

for (const [engine, CTX] of Object.entries(ENGINES)) {
  test(`[${engine}] OWNER CASE: «دوسية رياضيات توجيهي الفصل الأول، وبتوصلوها؟» -> «التوصيل لإربد» continues the dossier`, async () => {
    const [first, second] = await chat(['بدي دوسية رياضيات توجيهي الفصل الأول، وبتوصلوها؟', 'التوصيل لإربد'], CTX);
    assert.equal(first.session.focus, 'dossier');
    assert.equal(second.topic, 'dossier');
    assert.equal(second.session.focus, 'dossier');
    assert.deepEqual([second.session.dossier.subject, second.session.dossier.grade, second.session.dossier.semester, second.session.dossier.destination], ['رياضيات', 'توجيهي', 'الفصل الأول', 'إربد']);
    assert.doesNotMatch(second.text, STORE_POLICY, 'no product-delivery fees / times for a dossier');
    assert.match(second.text, /رسوم التوصيل والموعد والمنطقة بتأكدهم المكتبة/, 'fees / time / area left to the library');
    assert.match(second.text, /لإربد/);
    const msg = wa(second);
    assert.match(msg, DOSSIER_DETAILS); assert.match(msg, /بدي توصيل لإربد/);
    assert.equal(second.actions.filter((a) => a.kind === 'whatsapp').length, 1, 'one WhatsApp message');
  });

  test(`[${engine}] bare destinations and fee questions continue the dossier`, async () => {
    for (const [follow, place] of [['لإربد', 'لإربد'], ['عالزرقاء', 'للزرقاء'], ['على إربد', 'لإربد'], ['التوصيل لاربد', 'لإربد'], ['وقديش التوصيل؟', null], ['بتوصلوها عالسلط؟', 'للسلط']]) {
      const [, r] = await chat(['بدي دوسية رياضيات توجيهي الفصل الأول', follow], CTX);
      assert.equal(r.topic, 'dossier', follow);
      assert.doesNotMatch(r.text, STORE_POLICY, follow);
      assert.match(wa(r), DOSSIER_DETAILS, follow);
      if (place) assert.match(wa(r), new RegExp(`بدي توصيل ${place}`), follow);
      else assert.match(wa(r), /بدي توصيل/);
    }
  });

  test(`[${engine}] printing / scanning / binding keep their context when delivery is asked later`, async () => {
    for (const [start, kind, detail] of [['بدي أطبع 10 ورقات', 'print', /عدد الأوراق: 10/], ['بدي أعمل سكان لعقد', 'scan', /المسح الضوئي/], ['بدي أجلد مشروع تخرج', 'binding', /التجليد/]]) {
      for (const follow of ['التوصيل لإربد', 'لإربد', 'وقديش التوصيل؟']) {
        const [, r] = await chat([start, follow], CTX);
        assert.equal(r.session.focus, 'service', `${start} / ${follow}`);
        assert.equal(r.session.service.kind, kind);
        assert.equal(r.session.service.fulfilment, 'delivery');
        assert.doesNotMatch(r.text, STORE_POLICY, `${start} / ${follow}`);
        assert.match(wa(r), detail); assert.match(wa(r), /بدي توصيل/);
        if (follow !== 'وقديش التوصيل؟') assert.match(wa(r), /بدي توصيل لإربد/);
      }
    }
  });

  test(`[${engine}] topic change and return: dossier -> product -> store delivery -> back to the SAME dossier`, async () => {
    const r = await chat(['بدي دوسية رياضيات توجيهي الفصل الأول', 'بدي دفاتر مربعات', 'التوصيل لإربد', 'طيب والدوسية بتوصلوها لإربد؟'], CTX);
    assert.equal(r[1].topic, 'product');
    assert.equal(r[2].topic, 'info', 'a product in focus -> the store delivery policy, as approved');
    assert.match(r[2].text, /طلبات المتجر/);
    assert.equal(r[3].topic, 'dossier');
    assert.match(wa(r[3]), DOSSIER_DETAILS); assert.match(wa(r[3]), /بدي توصيل لإربد/);
    assert.doesNotMatch(r[3].text, STORE_POLICY);
  });

  test(`[${engine}] an explicit store-order question uses the store policy; the dossier is still there afterwards`, async () => {
    const r = await chat(['بدي دوسية رياضيات توجيهي الفصل الأول', 'قديش توصيل طلبات المتجر لإربد؟', 'وبالنسبة للدوسية؟'], CTX);
    assert.equal(r[1].topic, 'info'); assert.match(r[1].text, /طلبات المتجر/);
    assert.equal(r[2].topic, 'dossier'); assert.match(wa(r[2]), DOSSIER_DETAILS);
  });

  test(`[${engine}] a DIFFERENT dossier is a new request (never mixed into the previous one)`, async () => {
    const r = await chat(['بدي دوسية رياضيات توجيهي الفصل الأول', 'بدي دوسية فيزياء الصف العاشر'], CTX);
    assert.equal(r[1].session.dossier.subject, 'فيزياء'); assert.equal(r[1].session.dossier.grade, 'الصف العاشر');
    assert.equal(r[1].session.dossier.semester, null, 'the math term is not carried into the physics dossier');
    assert.doesNotMatch(wa(r[1]), /رياضيات/);
  });
}

test('destinations: governorates / main cities only (closed list) — never a street or a neighbourhood', () => {
  assert.equal(detectDestination(norm('التوصيل لإربد')), 'إربد');
  assert.equal(detectDestination(norm('عالزرقاء')), 'الزرقاء');
  assert.equal(detectDestination(norm('على السلط')), 'السلط');
  assert.equal(detectDestination(norm('للعقبة')), 'العقبة');
  assert.equal(detectDestination(norm('بتوصلوا لخلدا شارع الجامعة؟')), null);
  assert.equal(detectDestination(norm('معانا دوسية')), null, '«معانا» is not «معان»');
});
