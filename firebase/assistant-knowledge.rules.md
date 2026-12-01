# Firestore rule for the library assistant's settings — PROPOSAL (not deployed)

The admin tab «المساعد» saves the owner's confirmed services (availability only, never prices) / hours to `publicConfig/assistant`, and the
assistant reads that document in every visitor's browser. Today no rule matches `publicConfig`, so in production:

- visitors cannot read it → the assistant keeps the built-in defaults (every service "not confirmed"), no error;
- the owner cannot save it → the admin tab shows "فشل الحفظ".

Nothing breaks without the rule; the tab just cannot save. Deploying it is a separate step that needs the owner's
approval (it changes production Firestore rules). Add this block inside `match /databases/{database}/documents { … }`
of the rules that are live, next to the other `match` blocks:

```
    // Library assistant settings (service availability, hours, FAQ — no prices): everyone reads, only the owner writes.
    // No personal data, no products, no stock, no order data.
    match /publicConfig/{doc} {
      allow read: if doc == 'assistant';
      allow create, update: if doc == 'assistant' && isOwner()
        && request.resource.data.keys().hasOnly(['weeklyHours', 'hours', 'services', 'printDelivery', 'dossiers', 'faq', 'updatedAt'])
        && (!('weeklyHours' in request.resource.data) || request.resource.data.weeklyHours == null
            || (request.resource.data.weeklyHours is list && request.resource.data.weeklyHours.size() == 7))
        && (!('hours' in request.resource.data) || request.resource.data.hours == null
            || (request.resource.data.hours is string && request.resource.data.hours.size() <= 200))
        && (!('services' in request.resource.data) || request.resource.data.services is map)
        && (!('faq' in request.resource.data) || (request.resource.data.faq is list && request.resource.data.faq.size() <= 20))
        && (!('printDelivery' in request.resource.data) || request.resource.data.printDelivery in ['yes', 'no', 'unknown']);
      allow delete: if doc == 'assistant' && isOwner();
    }
```

`isOwner()` is the existing helper (uid == `config/roles.ownerUid`). Admins who are not the owner cannot change it.

Tested on the Firestore emulator (demo project) — see `tests/unit/libraryAssistant.test.mjs` for the content checks
and the emulator run in the report: anonymous read allowed; anonymous / signed-in non-owner write refused; owner
write allowed; unknown field or a non-string `hours` refused; other `publicConfig` documents unreadable.
