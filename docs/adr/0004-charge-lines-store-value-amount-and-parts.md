# A bill stores each Charge line's typed value, its amount, and each person's parts

A Charge line is stored with the value as typed (10%) and the amount it came to (90.00), and each Participant is stored with the parts of their Share, although the parts could be worked out again. A Share is a debt people were notified of and may have paid, so what they saw must not move when the calculation changes later. The server recalculates each line's amount and the Bill total and refuses a body that differs. On an equal bill it also works out the parts itself; on percent and by-item bills it only checks that the parts sum to each line and to each Share, and does not work out who owes what.

## Considered Options

- **Store only the typed values and calculate on every read.** Rejected: a later change to the calculation would change Shares already paid.
- **Store only the amounts.** Rejected: the receipt and an edited draft could no longer say "10%".
- **Let the server work out the split of percent and by-item bills too.** Rejected for now: it only checks the Shares of those bills today, and changing that is a larger change than Charge lines need.

## Consequences

- The form and the server call one calculation module (`lib/charges`), so their line amounts agree to the satang.
- On a percent or by-item bill, a body whose sums hold but whose split is unfair is accepted, as it is today.
- With whole-baht rounding on, the server also checks the rounding: every Share but the Owner's is the whole baht nearest to that person's own parts, and the Owner's takes the difference. A percent or by-item draft sent without parts is unfinished: it is stored unchecked, and checked when it is opened.
- Bills from before have no lines and no parts; they are read as before, with no migration.
- A bill sent without lines keeps the Shares it had before Charge lines, also with a typed Bill total: each person's part of the adjustment is their Share less their items, unless the Owner switches the adjustment's Split rule.
- Food discounts over the Items total are refused, also when a fee or a typed Bill total would keep the Bill total above zero.
- A discount's spare satang go only to people whose Share can carry them, so a voucher that cancels the fees does not refuse a bill over a satang. A Share below zero is refused; in rare bills (a typed total or a switched rule that leaves a person almost nothing) it is below zero by one satang only.
- A service charge and VAT can be in baht as well as in percent (27 December 2026): a shop may leave some dishes out of its 10%, so a scanned receipt's printed amounts are kept where the percent does not give them.
- A scanned receipt fills in Charge lines only when the items, the cancelled rows and the charges add up to the total it prints, within a baht of rounding (`lib/receipt/reconcile.ts`). Otherwise the printed total is used, the difference is an adjustment, and the person is told.
