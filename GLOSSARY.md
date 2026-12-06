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

## Relationships

- An account is either a **User** or an **Admin**, never both at once.
- Only an account with no bills (created or on) and no pending or accepted friend relation can be promoted from **User** to **Admin**; rejected or canceled friend history does not count.
- A demoted **Admin** becomes a **User**; whatever the account held before it was promoted is theirs again.
