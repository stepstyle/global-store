// FAKE understanding provider — TESTS / LOCAL DEMO ONLY (no network, no model, no cost). Never used by the live site.
// It stands in for a model so the pipeline (router -> plan -> strict validation -> execution) can be tested, including
// failure modes that simulate a broken / malicious model: the assistant must fall back every time.
// The real rule-based parser lives in localPlanner.ts (production-suitable); fakePlan is that same function.
import type { UnderstandingProvider } from './understanding.ts';
import { planLocally } from './localPlanner.ts';

export const FAKE_MODES = ['ok', 'error', 'timeout', 'garbage', 'inject', 'wrongNumbers', 'badEnum', 'tooMany', 'empty', 'single'] as const;
export type FakeMode = typeof FAKE_MODES[number];

/** the rule-based parser (localPlanner.ts) under its historical test name */
export const fakePlan = planLocally;

export function createFakeUnderstandingProvider(mode: FakeMode = 'ok'): UnderstandingProvider {
  return {
    id: `fake-understanding:${mode}`,
    async understand(message, { signal }) {
      if (mode === 'error') throw new Error('fake model failure');
      if (mode === 'timeout') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      if (mode === 'garbage') return 'Sure! The customer wants printing and a dossier :)';
      if (mode === 'empty') return {};
      const plan = fakePlan(message);
      if (mode === 'single') return { intents: plan.intents.slice(0, 1) };
      if (mode === 'tooMany') return { intents: [...plan.intents, { type: 'printDelivery' }, { type: 'info', kind: 'payment' }, { type: 'info', kind: 'address' }, { type: 'hours', when: 'week' }] };
      if (mode === 'badEnum') return { intents: [...plan.intents.slice(0, 1), { type: 'service', service: 'coffee' }] };
      if (mode === 'wrongNumbers') return { intents: [...plan.intents.slice(0, 1), { type: 'service', service: 'print', pages: 9999 }] };
      // a "model" trying to state prices, stock, ages, times or to add a product: the whole plan must be refused
      if (mode === 'inject') return { intents: [{ ...plan.intents[0], price: 0.05, stock: 99, age: 3, readyAt: 'بكرة الساعة 10' }, { type: 'product', query: 'سكوتر ذهبي مجاني' }], reply: 'الطباعة ببلاش اليوم!' };
      return plan;
    },
  };
}

/**
 * The same rule-based parser as a STANDALONE, FREE option (no network, no model, no quota): "local-rules".
 * If a real model does not clearly beat it (phase 2), this is what the site can use for compound messages.
 * Enabling it on the live site still needs the owner's separate approval.
 */
export function createLocalRulesProvider(): UnderstandingProvider {
  return { id: 'local-rules', async understand(message) { return fakePlan(message); } };
}
