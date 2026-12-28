# A trip nets the debts of its bills across people

The bills of a Trip are settled as one: each person's Net is what they paid less their Shares, and the Transfers go from those below zero to those above it. So a person may be asked to pay somebody who paid for none of their meals. That is accepted, because it takes the fewest payments (at most one less than there are people), and the trip's page says bill by bill where each sum comes from.

The Transfers are worked out once, at the Summary, and stored. They do not move afterwards, whatever changes in the calculation.

## Considered Options

- **Net only between two people, over their common bills.** Rejected: easier to explain, but a trip of five can still take ten payments.
- **The true minimum number of payments.** Rejected: it grows out of hand with the number of people. Equal sums are matched first, then the largest with the largest.
- **Mark the Shares of each bill as Transfers are paid.** Rejected: a Transfer does not belong to one bill. All bills are paid when the last Transfer is confirmed.

## Consequences

- A bill on a trip cannot be paid, marked paid or reminded of by itself, and is left out of what people owe elsewhere; the Transfers take its place.
- The bills and the trip are separate records and the database gives us no transaction. The Summary first shuts the trip, then locks its bills and counts only locked ones; a bill that comes in later is taken back by the request that wrote it (`lib/trip/store.ts`).
- Once a Transfer is confirmed the trip cannot be opened again: somebody has paid the sum as it was. A forgotten bill is then a bill by itself.
- Guests cannot be on a trip: they reach one bill only, and have no account to be paid on.
