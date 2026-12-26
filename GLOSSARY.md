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

**Charge line**
One amount on a bill beside its items, which raises or lowers the Bill total. Its kinds: service charge, VAT, fee, discount (on the food or on the fees), and adjustment (the difference left by a Bill total the Owner typed).
_Avoid_: extra, surcharge, tax line

**Split rule**
How one Charge line is divided between the Participants: in proportion to each person's items, or equally per person.
_Avoid_: split type (how the whole bill is split: equal, percent or by item)

## Relationships

- An account is either a **User** or an **Admin**, never both at once.
- Only an account with no bills (created or on) and no pending or accepted friend relation can be promoted from **User** to **Admin**; rejected or canceled friend history does not count.
- A demoted **Admin** becomes a **User**; whatever the account held before it was promoted is theirs again.
- A bill has one **Owner**, who is also one of its **Participants**.
- Only a by-item bill has a **Split rule** to choose per **Charge line**; on an equal bill every line is split equally, and on a percent bill every line follows each person's percent.
