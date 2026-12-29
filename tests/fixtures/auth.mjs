// A stand-in for the Firebase Auth web SDK, with one login. Signed in from
// the start unless the page has "test-signed-out" in localStorage, and as the
// owner unless "test-uid" there says who else.
export const FAMILY = { email: "family@example.com", password: "correct horse" };

const KEY = "test-signed-out";
const USER = { uid: localStorage.getItem("test-uid") || "hYIwNVlkHPQJmWLrTEmFA1xfK2G2", email: FAMILY.email };
const auth = {
  get currentUser() {
    return user;
  },
};
const listeners = [];
let user = localStorage.getItem(KEY) ? null : USER;
const tell = () => listeners.forEach((listener) => listener(user));

export const browserLocalPersistence = {};
export const initializeAuth = () => auth;
export const onAuthStateChanged = (_auth, listener) => {
  listeners.push(listener);
  setTimeout(() => listener(user), 0);
  return () => {};
};
export const signInWithEmailAndPassword = async (_auth, email, password) => {
  if (email !== FAMILY.email || password !== FAMILY.password) throw Object.assign(new Error("no"), { code: "auth/invalid-credential" });
  user = USER;
  localStorage.removeItem(KEY);
  tell();
};
export const sendPasswordResetEmail = async (_auth, email) => {
  window.__resetFor = email;
};
export const signOut = async () => {
  user = null;
  localStorage.setItem(KEY, "1");
  tell();
};
