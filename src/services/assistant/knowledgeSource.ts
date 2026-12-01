// Loads the owner's assistant settings (Firestore publicConfig/assistant) on top of the confirmed defaults.
// Read-only for visitors. Any failure (no backend in previews, missing document, rules not deployed yet, timeout)
// silently keeps the defaults — the assistant then says the services are not confirmed. Never throws.
import { BACKEND_ENABLED } from '../../config/deployEnv';
import { firestoreLite } from '../firebase';
import { DEFAULT_KNOWLEDGE, mergeKnowledge, type StoreKnowledge } from './knowledge.ts';

export const KNOWLEDGE_COLLECTION = 'publicConfig';
export const KNOWLEDGE_DOC = 'assistant';
const TIMEOUT_MS = 3000;

let cached: Promise<StoreKnowledge> | null = null;

export function loadAssistantKnowledge(): Promise<StoreKnowledge> {
  if (!cached) {
    cached = (async () => {
      if (!BACKEND_ENABLED) return DEFAULT_KNOWLEDGE;
      const lite = firestoreLite();
      if (!lite) return DEFAULT_KNOWLEDGE;
      try {
        const read = (async () => {
          const { m, db } = await lite;
          const snap = await m.getDoc(m.doc(db, KNOWLEDGE_COLLECTION, KNOWLEDGE_DOC));
          return snap.exists() ? mergeKnowledge(snap.data()) : DEFAULT_KNOWLEDGE;
        })();
        const timeout = new Promise<StoreKnowledge>((resolve) => setTimeout(() => resolve(DEFAULT_KNOWLEDGE), TIMEOUT_MS));
        return await Promise.race([read, timeout]);
      } catch {
        return DEFAULT_KNOWLEDGE;
      }
    })();
  }
  return cached;
}

/** after the owner saves new settings in the admin tab */
export function invalidateAssistantKnowledge(): void {
  cached = null;
}
