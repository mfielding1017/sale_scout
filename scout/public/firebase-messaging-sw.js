// Receives Sale Scout price-drop pushes while the app is closed.
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
firebase.initializeApp({
  apiKey: 'AIzaSyAtjyE4YoU3ioHGvt3tKgbGsWBoQuLDigM',
  appId: '1:641515763749:web:349e009f652684c6ade7cc',
  messagingSenderId: '641515763749',
  projectId: 'sale-scout-ff2a5',
  authDomain: 'sale-scout-ff2a5.firebaseapp.com',
  storageBucket: 'sale-scout-ff2a5.firebasestorage.app',
});
// The push carries a notification payload, so Firebase shows it automatically.
// No onBackgroundMessage handler here: adding one shows a second copy.
firebase.messaging();
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
