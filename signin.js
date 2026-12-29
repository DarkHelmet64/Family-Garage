// The family's logins. A device is asked once and stays signed in.
import {
  initializeAuth,
  browserLocalPersistence,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";

let auth;
let signedIn = false;

// Opening the app, the SDK checks a remembered login with the server before
// letting anything be read -- even the copy already on this device -- so a
// weak signal would hold up every start. Until the login has been read back,
// those checks are refused, which the SDK takes as being offline: it goes on
// with the login it has, and renews it with the first real read. A login
// that's been withdrawn is refused there, by the server.
function startWithoutWaiting() {
  const original = window.fetch;
  const hold = (input, options) => {
    const url = String(input?.url || input);
    if (/^https:\/\/(identitytoolkit|securetoken)\.googleapis\.com\//.test(url)) {
      return Promise.reject(new TypeError("Not while starting"));
    }
    return original.call(window, input, options);
  };
  window.fetch = hold;
  return () => {
    if (window.fetch === hold) window.fetch = original;
  };
}

// Has to run before Firestore is set up, which is how Firestore finds the
// login. Kept in localStorage rather than IndexedDB: Safari's can stall.
export function startSignIn(app) {
  const release = startWithoutWaiting();
  auth = initializeAuth(app, { persistence: browserLocalPersistence });
  // `onChange` runs once the remembered login (or lack of one) is known, and
  // again whenever this device signs in or out.
  return (onChange) => {
    let known = false;
    onAuthStateChanged(auth, (user) => {
      release();
      if (known && signedIn === !!user) return;
      known = true;
      signedIn = !!user;
      onChange(signedIn);
    });
  };
}

export const isSignedIn = () => signedIn;
export const userId = () => auth?.currentUser?.uid ?? null;
export const userEmail = () => auth?.currentUser?.email ?? null;
export const signOutHere = () => signOut(auth);

export function signInProblem(err) {
  switch (err?.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-email":
      return "That email and password don't match. Check them and try again.";
    case "auth/too-many-requests":
      return "Too many tries. Wait a few minutes, then try again.";
    case "auth/network-request-failed":
      return "Couldn't reach the server. Check your connection and try again.";
    case "auth/operation-not-allowed":
    case "auth/configuration-not-found":
      return "Email and password sign-in isn't turned on in Firebase yet.";
    case "auth/user-disabled":
      return "This login has been turned off in Firebase.";
    default:
      return `Couldn't sign in: ${err?.message || err}`;
  }
}

// `beforeSignIn` runs first with the login still absent. `skip`, if the
// database turns out not to need a login yet, offers going on without one.
export function renderSignIn(page, { beforeSignIn, stillOpen, skip }) {
  page.innerHTML = `
    <h1>Family Garage</h1>
    <div class="card">
      <form id="sign-in-form" class="stacked-form">
        <p class="hint">Sign in with your family login. This device will remember it.</p>
        <label for="sign-in-email">Email</label>
        <input id="sign-in-email" name="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" required />
        <label for="sign-in-password">Password</label>
        <input id="sign-in-password" name="password" type="password" autocomplete="current-password" required />
        <p class="form-error" id="sign-in-error" role="alert" hidden></p>
        <button type="submit" id="sign-in-submit">Sign in</button>
      </form>
      <div class="action-row">
        <button type="button" class="ghost" id="sign-in-forgot">Forgot password?</button>
        <button type="button" class="ghost" id="sign-in-skip" hidden>Not now</button>
      </div>
    </div>
  `;
  const find = (id) => page.querySelector(`#${id}`);
  const say = (text) => {
    find("sign-in-error").textContent = text;
    find("sign-in-error").hidden = !text;
  };

  find("sign-in-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = find("sign-in-submit");
    say("");
    button.disabled = true;
    button.textContent = "Signing in…";
    try {
      await beforeSignIn();
      await signInWithEmailAndPassword(auth, find("sign-in-email").value.trim(), find("sign-in-password").value);
    } catch (err) {
      say(signInProblem(err));
      button.disabled = false;
      button.textContent = "Sign in";
    }
  });

  find("sign-in-forgot").addEventListener("click", async () => {
    const email = find("sign-in-email").value.trim();
    if (!email) {
      say("Type your email first, then tap Forgot password.");
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      say(`If ${email} is one of the family's logins, a link to set a new password is on its way there.`);
    } catch (err) {
      say(signInProblem(err));
    }
  });

  find("sign-in-skip").addEventListener("click", skip);
  stillOpen().then((open) => {
    if (open && page.isConnected) find("sign-in-skip").hidden = false;
  });
}
