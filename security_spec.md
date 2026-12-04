# TwinTails Security Specification (Growth, Referral & Monetization System)

## Data Invariants

1. **Global Platform Mode Authority**: Only verified administrators (`isAdmin()`) may create or update `/platformSettings/global` or append to `/platformModeHistory/{historyId}`. Ordinary users can read `/platformSettings/global` to display live mode copy, but can never mutate `platformMode`, `dailyFreeLimit`, `referralRewardsEnabled`, or `referralCampaignVersion`.
2. **Immutable Referral Codes**: Each `/referralCodes/{code}` document is globally unique (`^[A-Z0-9]{8}$`), owned by `request.auth.uid`, and immutable once created. A user's `referralCode` on `/users/{userId}` can be set only once and never modified by the client.
3. **One-Time Anti-Abuse Referral Redemptions**: `/referralRedemptions/{inviteeUid}` is keyed by the invitee's verified UID, ensuring at most one redemption per account ever. Self-referral (`referrerUid == inviteeUid`), forged codes (missing `/referralCodes/{code}` or mismatched `ownerUid`), and granting rewards during `PREMIUM_MODE` are blocked at the database rule layer.
4. **Atomic Dual Referral Unlocks**: `/referralUnlocks/{uid}__{dayKey}__v{campaignVersion}` can only be created or updated inside the exact same atomic transaction that creates a brand-new `/referralRedemptions/{inviteeUid}` with `rewardGranted == true`, matching `dayKey` and `campaignVersion`, and strictly for `uid == request.auth.uid` (invitee) or `uid == referrerUid`.
5. **Monotonic Daily Episode Allowance**: `/users/{userId}/dailyAllowance/{dayKey}` tracks unique watched episodes for the Africa/Lagos midnight (`00:00 WAT`) calendar day. Users can never delete their daily allowance document or decrement `usedCount` / `startedEpisodeKeys.size()`.
6. **Privilege & Monetization Isolation**: Ordinary users cannot modify `accountStatus`, `verifiedStudents`, `admins`, `adminEmails`, or activate their own `premiumApplications` (`paymentStatus: 'active'`).

## The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Ordinary user switches global mode**: `UPDATE /platformSettings/global` as non-admin with `{ platformMode: "REFERRAL_MODE" }`.
2. **Admin sets invalid mode enum**: `UPDATE /platformSettings/global` with `{ platformMode: "UNLIMITED_FREE" }`.
3. **Mode/flag mismatch**: `UPDATE /platformSettings/global` with `{ platformMode: "PREMIUM_MODE", referralRewardsEnabled: true }`.
4. **Campaign version rollback**: `UPDATE /platformSettings/global` decreasing `referralCampaignVersion` from `3` to `1`.
5. **Audit log tampering**: `UPDATE` or `DELETE /platformModeHistory/{id}` even as admin.
6. **Self-referral redemption**: `CREATE /referralRedemptions/userA` as `userA` with `{ inviteeUid: "userA", referrerUid: "userA", referralCode: "CODE1234" }`.
7. **Forged referral code**: `CREATE /referralRedemptions/userB` referencing non-existent `/referralCodes/FAKECODE`.
8. **Referral reward during Premium Mode**: `CREATE /referralRedemptions/userB` with `{ rewardGranted: true }` while `/platformSettings/global.platformMode == "PREMIUM_MODE"`.
9. **Forged standalone referral unlock**: `CREATE /referralUnlocks/userA__2026-12-04__v1` without atomically creating a valid `/referralRedemptions/{inviteeUid}` in the same transaction.
10. **Daily episode counter reset**: `UPDATE /users/userA/dailyAllowance/2026-12-04` reducing `usedCount` from `10` to `0` or `DELETE` on the allowance doc.
11. **User mutates own referralCode or referredBy**: `UPDATE /users/userA` changing an existing `referralCode` or `referredBy` field.
12. **User self-activates Premium or Student badge**: `UPDATE /premiumApplications/{id}` with `{ paymentStatus: "active" }` or `CREATE /verifiedStudents/userA` as non-admin.
