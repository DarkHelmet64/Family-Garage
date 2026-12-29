// Who each login is. firestore.rules is what enforces this; the app reads it
// to show each person only what they can do, and the two have to match.
// These are User UIDs from the Firebase console, which aren't secret.

// Full access, and approves what the others send in.
export const OWNER = "RgdrVXUcZRRC884Xbms7ixqmzqE2";

// Can see everything. The fill-ups and services they add or change wait for
// the owner's approval.
export const MEMBERS = ["6ZCVJBYGI9XbyTYEUAAoNEsdDRl2", "bpPlZmjZ0pd7xhYHsYYXw9VygUk1"];

// No login at all only gets this far while the database is still open to
// anyone, when there's nothing to hold back.
export const isMember = (uid) => !!uid && uid !== OWNER;
