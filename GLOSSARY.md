# Glossary

The words SmartBill uses for its people and things. One meaning per word.

## People

**User**
An account that splits bills: it opens bills, joins them, has friends, pays and gets paid, and receives notices.
_Avoid_: member, customer

**Admin**
An account that runs the service and does nothing else: it views and manages users, bills and the audit trail, but never splits a bill, has no friends, no payout account and receives no bill notices. An admin is never also a User; a person who wants both holds two accounts.
_Avoid_: superuser, moderator, "admin user"

**Guest**
A person without an account who reaches one bill through a guest access link.
_Avoid_: visitor, anonymous user

**Deleted user**
The account of a person whose data was erased at their request. The row stays as a tombstone named "ผู้ใช้ที่ถูกลบ" with no email, bank, PromptPay or LINE, so bills that point at it keep working. It cannot sign in, appear in search or receive notices, and its email can be registered again.
_Avoid_: removed user, inactive user, ex-user

**Pending registration**
A filled-in sign-up form held (password already hashed) until its owner opens the link mailed to the address and confirms. It is not an account: it cannot sign in, is not found by search, and disappears when the link is used or 24 hours after the last link was made, at most 7 days after the registration.
_Avoid_: unverified account, draft account

**Verified email**
An account whose address its owner proved by opening a mailed link (or by completing a password reset): `emailVerifiedAt` is set. Every account made after this change is verified from its first sign-in.
_Avoid_: confirmed account, activated

**Unverified old account**
An account made before email verification existed, with no `emailVerifiedAt`. It keeps working in full; settings shows a banner and lets its owner verify. Its address may be made up.
_Avoid_: legacy user, inactive

**Owner**
The User who opened the bill and paid the shop; the others pay their Shares to them.
_Avoid_: creator, host, payer

**Participant**
A person on a bill, the Owner included: a User, a Guest, or a name whose Guest has not joined yet.
_Avoid_: member, friend

## Money on a bill

**Share**
What one Participant owes of a bill. It is the sum of its parts: their items, their part of each Charge line, and the rounding when Shares are rounded to whole baht.
_Avoid_: portion, debt

**Items total**
The sum of the bill's items, before any Charge line.
_Avoid_: subtotal

**Bill total**
What the Owner paid the shop: the Items total with every Charge line applied. The Shares sum to it.
_Avoid_: grand total, net total

**Trip**
The bills of one group of Users, settled together. It is open while bills are added, summed up by its maker, and closed once every Transfer is confirmed. Its bills are not paid by themselves.
_Avoid_: group, event, tab

**Net**
What a person paid on a Trip's bills less their Shares of them. Above zero they get money back, below zero they send it.
_Avoid_: balance, settlement

**Transfer**
One sum one person sends another to settle a Trip. It is confirmed by a slip, or by the receiver's word.
_Avoid_: payment (that is of a Share), debt

**Summary**
The maker's act that ends the adding of bills: it locks them and stores the Transfers. It can be undone until a Transfer is confirmed.
_Avoid_: closing (a Trip closes when the Transfers are done), checkout

**Charge line**
One amount on a bill beside its items, which raises or lowers the Bill total. Its kinds: service charge, VAT, fee, discount (on the food or on the fees), and adjustment (the difference left by a Bill total the Owner typed).
_Avoid_: extra, surcharge, tax line

**Split rule**
How one Charge line is divided between the Participants: in proportion to each person's items, or equally per person.
_Avoid_: split type (how the whole bill is split: equal, percent or by item)

## Personal data

**Erasure**
An Admin's deletion of an account on the person's request: personal data is removed or anonymised, pictures are destroyed, shared bills stay. It waits while money is open on a published bill.
_Avoid_: delete (for the bill-splitting records themselves), purge

**Data export**
The JSON copy of one person's data that an Admin downloads and hands to them.
_Avoid_: backup, dump

## Relationships

- An account is either a **User** or an **Admin**, never both at once.
- An account is created only from a **Pending registration** whose link was opened and confirmed; a **Guest** has no email and is never verified.
- Only an account with no bills (created or on) and no pending or accepted friend relation can be promoted from **User** to **Admin**; rejected or canceled friend history does not count.
- A demoted **Admin** becomes a **User**; whatever the account held before it was promoted is theirs again.
- Erasure of an account anonymises it and never removes the row; a bill keeps its amounts and statuses and shows the person as a **Deleted user**.
- A bill has one **Owner**, who is also one of its **Participants**.
- Only a by-item bill has a **Split rule** to choose per **Charge line**; on an equal bill every line is split equally, and on a percent bill every line follows each person's percent.
