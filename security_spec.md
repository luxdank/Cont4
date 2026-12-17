# Multi-Tenant Firestore Security Specification

## 1. Data Invariants
1. Every tenant sub-resource (`/tenants/{tenantId}/config/*`, `sectors`, `links`, `leads`, `pixClicks`, `linkClicks`, `stats`, `members`) MUST verify that `/tenants/{tenantId}` exists and enforce tenant isolation via the Master Gate (`/tenants/{tenantId}/members/{request.auth.uid}` or tenant `ownerUid`).
2. Only verified authenticated users (`request.auth != null && request.auth.token.email_verified == true`) can create tenants, modify tenant configs/links/sectors, invite/manage members, or read PII (`leads`) and click telemetry (`pixClicks`, `linkClicks`).
3. Public Bio visitors (unauthenticated) may ONLY:
   - `get` `/slugs/{slug}` (lookup only, `list` forbidden)
   - `get` `/tenants/{tenantId}/config/public` (excludes private `evolutionApiKey`)
   - `get, list` `/tenants/{tenantId}/sectors` and `/tenants/{tenantId}/links`
   - `create` a strictly validated `LeadRecord` (`status == 'redirected'`), `PixClickRecord`, or `LinkClickRecord` for an existing tenant
   - Increment `totalVisits` by exactly `+1` on `/tenants/{tenantId}/stats/visits`
4. Legacy root PII collections (`/leads`, `/pixClicks`, `/linkClicks`) are strictly restricted to the platform super-admin (`lhgsdos@gmail.com` with `email_verified == true`).
5. `ownerUid`, `tenantId`, and `createdAt` are immutable once created. Timestamps on tenant/member/invite writes must equal `request.time`.

## 2. Adversarial "Dirty Dozen" Attack Payloads
1. **Cross-Tenant Lead Read**: Non-member reads `/tenants/novaisp/leads/lead-1` -> DENIED.
2. **Shadow Field Injection on Tenant Create**: User creates `/tenants/acme` with extra field `isSuperAdmin: true` -> DENIED by `hasOnly`.
3. **Owner Spoofing**: User A creates `/tenants/acme` with `ownerUid: "userB"` -> DENIED by `data.ownerUid == request.auth.uid`.
4. **Unverified Email Admin Spoof**: Token with `email: "lhgsdos@gmail.com"` and `email_verified: false` reads `/leads` -> DENIED.
5. **Blanket Tenant Listing**: Non-super-admin runs `list` on `/tenants` or `/slugs` -> DENIED.
6. **Secret Key Leak**: Unauthenticated visitor reads `/tenants/novaisp/config/integrations` (`evolutionApiKey`) -> DENIED.
7. **ID Poisoning**: Attacker writes `/tenants/novaisp/leads/<1500-char-id>` -> DENIED by `isValidId()`.
8. **Self-Role Escalation**: Editor updates `/tenants/novaisp/members/{theirUid}` to `role: 'owner'` -> DENIED (only owner/admin or super-admin can manage roles, and owner role cannot be spoofed).
9. **Stat Counter Tampering**: Anonymous visitor updates `/tenants/novaisp/stats/visits` with `totalVisits: 999999` or modifies `name` -> DENIED by `totalVisits == existing().totalVisits + 1`.
10. **Orphaned Lead Write**: Visitor writes `/tenants/nonexistent-tenant/leads/lead-1` -> DENIED by `exists(/tenants/$(tenantId))`.
11. **Lead Status Tampering by Visitor**: Anonymous visitor creates lead with `status: 'contacted'` or updates existing lead -> DENIED.
12. **Client Timestamp Forgery**: User creates `/tenants/acme` with `createdAt` set to past date instead of `request.time` -> DENIED.
