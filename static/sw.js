// Service Worker for RIT Transport Management System
// Handles Chrome Push Notifications and Notification Click Navigation

self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
    event.waitUntil((async () => {
        let payload = {
            title: 'RIT Transport Notification',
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
        } else {
            // Empty or tickle payload: fetch latest notification for this subscription
            try {
                const sub = await self.registration.pushManager.getSubscription();
                if (sub && sub.endpoint) {
                    const res = await fetch('/api/push/latest?endpoint=' + encodeURIComponent(sub.endpoint), {
                        cache: 'no-store'
                    });
                    if (res.ok) {
                        const data = await res.json();
                        if (data.success && data.notification) {
                            payload = data.notification;
                        }
                    }
                }
            } catch (err) {}
        }

        const title = payload.title || 'RIT Transport Notification';
        const body = payload.message || payload.body || 'You have an important campus transport notification.';
        const targetUrl = payload.url || (payload.metadata && payload.metadata.url) || payload.click_action || '/';
        const isUrgent = payload.priority === 'HIGH' || payload.priority === 'CRITICAL' || payload.alert_type === 'EMERGENCY_SOS' || payload.alert_type === 'BUS_DELAY';

        const options = {
            body: body,
            icon: '/static/rit-logo.png',
            badge: '/static/rit-logo.png',
            tag: payload.tag || ('rit-alert-' + (payload.id || Date.now())),
            data: {
                url: targetUrl,
                alert_type: payload.alert_type,
                timestamp: payload.timestamp || Date.now()
            },
            vibrate: isUrgent ? [300, 100, 300, 100, 300] : [200, 100, 200],
            requireInteraction: isUrgent,
            renotify: true
        };

        // Notify open window clients so in-page UI can update instantly
        try {
            const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
            for (let client of windowClients) {
                client.postMessage({
                    type: 'RIT_PUSH_RECEIVED',
                    payload: payload
                });
            }
        } catch (e) {}

        return self.registration.showNotification(title, options);
    })());
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    let targetUrl = (event.notification.data && event.notification.data.url) || '/';
    if (!targetUrl.startsWith('http')) {
        targetUrl = self.location.origin + (targetUrl.startsWith('/') ? '' : '/') + targetUrl;
    }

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
