// Service Worker for RIT Transport Management System
// Handles Chrome Push Notifications and Notification Click Navigation

self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
    let payload = {
        title: 'RIT Transport Alert',
        message: 'New campus transport update available.',
        url: '/',
        tag: 'rit-push-' + Date.now()
    };

    if (event.data) {
        try {
            payload = event.data.json();
        } catch (e) {
            try {
                payload.message = event.data.text();
            } catch (err) {}
        }
    }

    const title = payload.title || 'RIT Transport Notification';
    const options = {
        body: payload.message || payload.body || 'You have an important campus transport notification.',
        icon: '/static/rit-logo.png',
        badge: '/static/rit-logo.png',
        tag: payload.tag || ('rit-alert-' + Date.now()),
        data: {
            url: payload.url || payload.click_action || '/'
        },
        vibrate: [200, 100, 200],
        requireInteraction: payload.priority === 'HIGH' || payload.priority === 'CRITICAL'
    };

    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const targetUrl = (event.notification.data && event.notification.data.url) || '/';

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
            for (let client of windowClients) {
                if (client.url.includes(self.location.origin) && 'focus' in client) {
                    client.navigate(targetUrl);
                    return client.focus();
                }
            }
            if (clients.openWindow) {
                return clients.openWindow(targetUrl);
            }
        })
    );
});
