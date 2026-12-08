
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDWCMmI8ywNcjAkfaJ-5Y4oEFbGDBqCRZg",
  authDomain: "buyzo-shopping.firebaseapp.com",
  projectId: "buyzo-shopping",
  storageBucket: "buyzo-shopping.firebasestorage.app",
  messagingSenderId: "679516894540",
  appId: "1:679516894540:web:476b28bf4dedc009c5cbe9",
  measurementId: "G-ZRM5V4LKVP"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);

export const BACKEND_URL = "https://buyzo-53i6.onrender.com";
