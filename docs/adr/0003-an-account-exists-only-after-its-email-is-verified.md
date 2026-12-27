# An account exists only after its email is verified

Registering creates no account. The form is held as a pending registration, with the password already hashed, and a link is mailed to the address; opening the link and pressing its button creates the account. We chose this over an account with an "unverified" flag, because an account that does not exist needs no rules: it cannot sign in, be found, befriended or added to a bill, and it holds nobody's username, account number, PromptPay number or address.

## Considered Options

- **Create the account at once, flagged unverified, and refuse its sign-in.** Rejected: the row takes a username, an account number and a PromptPay number for an address nobody proved, every place that finds or adds a person has to leave it out, and a stranger could hold somebody's address with a password the stranger knows.
- **Let an unverified account sign in but not receive money.** Rejected: every way to be paid would need the check.
- **Confirm as soon as the link is opened.** Rejected: programs that scan mail open links, and would use the link up or confirm an address its owner never confirmed.

## Consequences

- Registration depends on mail. In production without SMTP it is refused before anything is stored; a mail that fails is logged, the page still says to check the mail, and asking for the link again sends a new one.
- The link works once, for 24 hours, and only its hash is stored. The latest registration for an address replaces the earlier one and its link; asking for the link again replaces the link and keeps the form.
- Registering does not say whether an address has an account. The username, account number and PromptPay number are checked first and refused the same way for every address. The form is stored before the answer, so a person whose form could not be stored is told. For an address that has an account the same database call is made, aimed at no row, so nothing is stored and a failure tells nothing. A call that stores nothing is a few milliseconds faster, which the third of a second for the password's hash hides from a stranger with 20 tries an hour: accepted. The answer does not wait for counting the mail or sending it. The owner of an address that has an account gets a mail that says so, with links to sign in and to set a new password.
- One address gets at most 3 of these mails an hour, and the whole site sends at most 300 a day. Past a limit nothing is mailed, and register and "send again" answer as always. A registration past a limit still replaces the earlier one and its link, or a corrected account number would be lost; its owner asks for the link once the limit is over. "Send again" past a limit changes nothing. The link for an older account has its own limit of 3 an hour, and settings tells its owner when a limit is reached.
- A link that is asked for again and whose mail fails gives its place back to the earlier link.
- Nothing is reserved while a registration is pending. If the username, account number, PromptPay number or address was taken by the time the button is pressed, no account is created, the page names what was taken, and the person registers again.
- Pressing creates the account first and removes the pending registration last. A press that stops in between loses nothing: the next one finishes. Every registration carries the id its account will get, so two presses at once, or a second one after a lost answer, find the same account and never make another. Because a deleted account keeps its row under that id (ADR 0002), an old link cannot bring it back.
- Two presses at the same moment can both be told that it worked. The one that removed the pending registration writes the audit rows.
- An address is accepted only if mail goes to exactly the text that is stored. Otherwise the link would prove one address and the account would hold another.
- Accounts from before have no `emailVerifiedAt`. They keep working in full, and nothing at sign-in asks for it. Settings offers the owner a link that sets it, and a completed password reset sets it too.
- A pending registration is personal data of somebody without an account, so no erasure is asked for it: it goes when the link is used or 24 hours after the last link was made. A new link can be asked for only as long as it would end within 7 days of the registration, so nobody can keep a form alive by asking again.
