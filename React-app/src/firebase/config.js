import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, connectAuthEmulator } from "firebase/auth";
import { initializeFirestore } from "firebase/firestore";
import {
  getDatabase,
  ref,
  get,
  set,
  push,
  update,
  remove,
  onValue,
  query,
  orderByChild,
  equalTo,
  runTransaction,
  connectDatabaseEmulator,
} from "firebase/database";
import { getFunctions, httpsCallable, connectFunctionsEmulator } from "firebase/functions";

const firebaseConfig = {
  apiKey: "AIzaSyDPql5-GKYCCyfpSbpwlZ3E_zLpnqKb_nE",
  authDomain: "test-21190.firebaseapp.com",
  databaseURL: "https://test-21190-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "test-21190",
  storageBucket: "test-21190.firebasestorage.app",
  messagingSenderId: "278421424793",
  appId: "1:278421424793:web:b4957fb97a3e5092758608",
  measurementId: "G-YE2500CC5F",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

// Keep Firestore for backward compatibility if needed
const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  useFetchStreams: false,
});

// Realtime Database & Cloud Functions
const database = getDatabase(app);
const functions = getFunctions(app);

if (import.meta.env.VITE_USE_EMULATOR === "true") {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectDatabaseEmulator(database, "127.0.0.1", 9000);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}

export {
  app,
  auth,
  db,
  database,
  functions,
  httpsCallable,
  ref,
  get,
  set,
  push,
  update,
  remove,
  onValue,
  query,
  orderByChild,
  equalTo,
  runTransaction,
  GoogleAuthProvider,
  signInWithPopup,
};
