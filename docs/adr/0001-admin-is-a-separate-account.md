# An Admin is a separate account, never also a User

An account with the admin role runs the service and does nothing else: it cannot open the bill-splitting pages or their APIs, cannot be found, befriended or added to a bill, and receives no bill notices. A person who both runs the service and splits bills holds two accounts. We chose this over letting an admin also use the app as a User, because one account doing both mixes personal money with oversight of everyone else's, and made every user page and API a place where admin power and personal data meet.

## Considered Options

- **Admin is also a User** (the state before this decision: only the menu hid the user pages). Rejected for the reason above.
- **Admin is view only, with no writes.** Rejected: the admin tools (suspend, set role, sign out everywhere, reset link, fix a bill) are how the service is supported.

## Consequences

- Only an account with no bills and no pending or accepted friend relation can be promoted.
- Admins already holding bills or friends keep them untouched but cannot reach them until demoted; the last active admin cannot be demoted, so a sole admin in that state needs a second admin account to get them back.
- An admin already on someone's bill stays on it; admins are refused only when newly added.
