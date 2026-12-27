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

## Personal data

**Erasure**
An Admin's deletion of an account on the person's request: personal data is removed or anonymised, pictures are destroyed, shared bills stay. It waits while money is open on a published bill.
_Avoid_: delete (for the bill-splitting records themselves), purge

**Data export**
The JSON copy of one person's data that an Admin downloads and hands to them.
_Avoid_: backup, dump

## Relationships

- An account is either a **User** or an **Admin**, never both at once.
- Only an account with no bills (created or on) and no pending or accepted friend relation can be promoted from **User** to **Admin**; rejected or canceled friend history does not count.
- A demoted **Admin** becomes a **User**; whatever the account held before it was promoted is theirs again.
- Erasure of an account anonymises it and never removes the row; a bill keeps its amounts and statuses and shows the person as a **Deleted user**.
