# Erasing an account keeps a tombstone and the audit rows

When a person asks for their data to be erased, an Admin deletes the account, and the account row stays under its id as a tombstone: a fixed name, no email, bank, PromptPay or LINE, no way to sign in. Their name, pictures, drafts, friends and notices go; the bills they share with others stay, with the amounts and statuses as they were. The audit rows about them stay too, with the personal fields blanked. We chose this because bills point at accounts by id: the other people on a bill must keep their records. Free text is not searched for the person: a bill's title, description and item names, and the text of notices already sent to others, stay as written and can still name them.

## Considered Options

- **Remove the account row.** Rejected: every bill they created or joined points at it, so the bill pages, the guest page and the admin pages would lose the owner or the participant, and an open session would fail instead of ending.
- **Keep the row as it is and only suspend it** (the state before this decision). Rejected: that erases nothing.
- **Delete the audit rows about the person.** Rejected: it would also remove what Admins did to the account, and the trace of the deletion itself.

## Consequences

- The audit trail is no longer strictly add-only. An erasure blanks, on rows by or about the person, their email, address and browser, and the name, email and reason (`meta.name`, `meta.email`, `meta.reason`, the last typed by an Admin); their name on payment rows (`meta.participant`); and their email where an Admin filtered an export of the trail by it (`meta.filters.actor`). A row written after the erasure, by a request that was under way, is blanked as it is written.
- The trail can still name the person: in bill titles, which are free text; and on payment rows of other people where the name cannot be tied to them, because the bill was deleted since, because another row of the bill has the same name, or because their name on the bill was changed later.
- An account with money open on a published bill cannot be erased until an Admin has settled that bill.
- It cannot be undone, and there is no transaction to roll it back: the steps are ordered so that a run which stopped half way is finished by running it again, and the tombstone is written last. A run that stopped after removing something leaves an audit row with counts.
- Every query for a person someone can find, add or notify has to leave out rows with `deletedAt` set. A new field on the User model needs a rule in `ERASE_MAP` (`lib/eraseAccount.ts`); a test fails without one.
