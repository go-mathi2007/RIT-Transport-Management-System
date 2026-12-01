/**
 * RIT Transport Management System - Chrome Push Notifications Client
 * Manages Service Worker registration, VAPID key exchange, PushManager device subscription,
 * persistent server subscription sync, and native Chrome background push delivery.
 */

(function () {
    let swRegistration = null;
    let pollInterval = null;
    let cachedVapidKey = null;
    const SHOWN_NOTIFS_KEY = "rit_shown_notifications_v1";

    function getShownIds() {
        try {
            const raw = localStorage.getItem(SHOWN_NOTIFS_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch (e) {
            return [];
        }
    }

    function addShownId(id) {
        try {
            const list = getShownIds();
            if (!list.includes(id)) {
                list.push(id);
                if (list.length > 200) list.shift();
                localStorage.setItem(SHOWN_NOTIFS_KEY, JSON.stringify(list));
            }
        } catch (e) {}
    }

    function urlB64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
        const base64 = (base64String + padding)
            .replace(/-/g, '+')
            .replace(/_/g, '/');
        const rawData = window.atob(base64);
        const outputArray = new Uint8Array(rawData.length);
        for (let i = 0; i < rawData.length; ++i) {
            outputArray[i] = rawData.charCodeAt(i);
        }
        return outputArray;
    }

    async function getVapidPublicKey() {
        if (cachedVapidKey) return cachedVapidKey;
        try {
            const res = await fetch("/api/push/vapid-public-key", { cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (data.success && data.publicKey) {
                    cachedVapidKey = data.publicKey;
                    return cachedVapidKey;
                }
            }
        } catch (e) {
            console.warn("Could not retrieve VAPID public key:", e);
        }
        return null;
    }

    async function getActiveRegistration() {
        if (!("serviceWorker" in navigator) || !("Notification" in window)) {
            console.log("Service Worker or Notifications not supported in this browser.");
            return null;
        }

        try {
            if (!swRegistration) {
                swRegistration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
                console.log("RIT Transport Service Worker registered:", swRegistration.scope);
            }
            // Await ready state so service worker is actively controlling and ready for PushManager
            const readyReg = await navigator.serviceWorker.ready;
            swRegistration = readyReg;

            // Listen for messages from the service worker (e.g. background push received)
            if (!window._ritSwMessageListenerAttached) {
                navigator.serviceWorker.addEventListener("message", (event) => {
                    if (event.data && event.data.type === "RIT_PUSH_RECEIVED") {
                        console.log("Background push received via Service Worker:", event.data.payload);
                        if (event.data.payload && event.data.payload.id) {
                            addShownId(event.data.payload.id);
                        }
                    }
                });
                window._ritSwMessageListenerAttached = true;
            }

            return readyReg;
        } catch (err) {
            console.warn("Service Worker registration/ready failed:", err);
            return swRegistration;
        }
    }

    async function ensurePushSubscription(extraData = null) {
        if (Notification.permission !== "granted") {
            return null;
        }

        const reg = await getActiveRegistration();
        if (!reg || !("pushManager" in reg)) {
            return null;
        }

        try {
            const vapidKey = await getVapidPublicKey();
            if (!vapidKey) {
                console.warn("VAPID public key unavailable from server.");
                return null;
            }
            const expectedAppServerKey = urlB64ToUint8Array(vapidKey);

            let subscription = await reg.pushManager.getSubscription();
            let needNewSub = !subscription;

            // Check if existing subscription is a dummy mock or has mismatched VAPID key
            if (subscription) {
                const ep = subscription.endpoint || "";
                if (ep.includes("dummy") || ep.includes("rit-push-")) {
                    console.log("Found dummy push subscription; unsubscribing and renewing...");
                    try { await subscription.unsubscribe(); } catch (e) {}
                    needNewSub = true;
                } else if (subscription.options && subscription.options.applicationServerKey) {
                    const currentKeyBytes = new Uint8Array(subscription.options.applicationServerKey);
                    let keysMatch = currentKeyBytes.length === expectedAppServerKey.length;
                    if (keysMatch) {
                        for (let i = 0; i < currentKeyBytes.length; i++) {
                            if (currentKeyBytes[i] !== expectedAppServerKey[i]) {
                                keysMatch = false;
                                break;
                            }
                        }
                    }
                    if (!keysMatch) {
                        console.log("Existing subscription applicationServerKey differs from server VAPID key; renewing...");
                        try { await subscription.unsubscribe(); } catch (e) {}
                        needNewSub = true;
                    }
                }
            }

            if (needNewSub) {
                subscription = await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: expectedAppServerKey
                });
                console.log("Fresh Chrome PushManager subscription created successfully.");
            }

            if (subscription) {
                await syncSubscriptionToServer(subscription, extraData);
                return subscription;
            }
        } catch (err) {
            console.warn("PushManager subscription attempt failed:", err);
        }
        return null;
    }

    async function syncSubscriptionToServer(subscription, extraData = null) {
        try {
            let subPayload = {
                userAgent: navigator.userAgent,
                permission: Notification.permission,
                platform: navigator.platform,
                timestamp: Date.now()
            };

            if (extraData && typeof extraData === "object") {
                if (extraData.bus_id !== undefined && extraData.bus_id !== null) {
                    subPayload.bus_id = extraData.bus_id;
                }
                if (extraData.bus_number) {
                    subPayload.bus_number = extraData.bus_number;
                }
            } else {
                try {
                    const savedBusId = localStorage.getItem("rit_visitor_bus_id");
                    if (savedBusId) subPayload.bus_id = parseInt(savedBusId, 10) || undefined;
                } catch (e) {}
            }

            if (subscription) {
                subPayload.subscription = subscription.toJSON ? subscription.toJSON() : subscription;
                subPayload.endpoint = subscription.endpoint;
                if (subscription.toJSON && subscription.toJSON().keys) {
                    subPayload.keys = subscription.toJSON().keys;
                }
            }

            const res = await fetch("/api/push/subscribe", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(subPayload)
            });
            if (res.ok) {
                console.log("Push subscription successfully synced to BusMate server.");
            }
        } catch (e) {
            console.warn("Error syncing push subscription to server:", e);
        }
    }

    async function requestNotificationPermission() {
        if (!("Notification" in window)) {
            alert("Chrome Push Notifications are not supported by this browser.");
            return "unsupported";
        }

        const perm = await Notification.requestPermission();
        updateNotificationUiState(perm);

        if (perm === "granted") {
            const sub = await ensurePushSubscription();
            showLocalChromeNotification({
                id: "welcome-" + Date.now(),
                title: "🔔 RIT Transport Notifications Enabled",
                message: "You will now receive Chrome notifications for transport notices, driver alerts, and bus updates even when logged out.",
                url: window.location.pathname
            });
            startNotificationPoller();
        }
        return perm;
    }

    function updateNotificationUiState(perm) {
        const btns = [
            document.getElementById("btnTogglePush"),
            document.getElementById("btnTogglePushTopbar"),
            document.getElementById("btnTogglePushPane")
        ].filter(Boolean);

        btns.forEach(btn => {
            if (perm === "granted") {
                btn.textContent = "🔔 Notifications Active ✓";
                btn.style.background = "#16a34a";
                btn.style.color = "#ffffff";
                btn.title = "Chrome push notifications are enabled.";
            } else if (perm === "denied") {
                btn.textContent = "🔕 Notifications Blocked";
                btn.style.background = "#dc2626";
                btn.style.color = "#ffffff";
                btn.title = "Notifications were blocked in your browser settings. Enable them in site permissions.";
            } else {
                btn.textContent = "🔔 Enable Notifications";
                btn.style.background = "#075fce";
                btn.style.color = "#ffffff";
            }
        });
    }

    async function showLocalChromeNotification(notif) {
        if (!("Notification" in window) || Notification.permission !== "granted") {
            return;
        }

        const title = notif.title || "RIT Transport Notification";
        const body = notif.message || notif.body || "New campus transport update available.";
        let targetUrl = notif.url;

        let meta = {};
        if (notif.metadata_json) {
            try {
                meta = typeof notif.metadata_json === "string" ? JSON.parse(notif.metadata_json) : notif.metadata_json;
            } catch (e) {}
        }

        if (!targetUrl && meta && meta.url) {
            targetUrl = meta.url;
        }

        if (!targetUrl) {
            const alertType = notif.alert_type || "";
            const busNum = (meta && meta.bus_number) || notif.bus_number || "";
            if (alertType === "ADMIN_NOTICE") {
                targetUrl = window.location.pathname.includes("faculty") ? "/faculty#notices" : "/student#notices";
            } else if (alertType === "BUS_FULL" || alertType === "EMERGENCY_SOS" || alertType === "BUS_DELAY") {
                if (window.location.pathname.includes("transport-incharge")) {
                    targetUrl = "/transport-incharge/dashboard";
                } else if (busNum) {
                    targetUrl = `/live-map?bus=${encodeURIComponent(busNum)}`;
                } else {
                    targetUrl = "/live-map";
                }
            } else {
                targetUrl = window.location.pathname;
            }
        }

        const options = {
            body: body,
            icon: "/static/rit-logo.png",
            badge: "/static/rit-logo.png",
            tag: "rit-alert-" + notif.id,
            data: { url: targetUrl },
            vibrate: [200, 100, 200]
        };

        const reg = await getActiveRegistration();
        if (reg && reg.showNotification) {
            try {
                await reg.showNotification(title, options);
                return;
            } catch (e) {}
        }

        try {
            const n = new Notification(title, options);
            n.onclick = function (e) {
                e.preventDefault();
                window.focus();
                if (targetUrl) window.location.href = targetUrl;
                n.close();
            };
        } catch (err) {}
    }

    async function checkAndDisplayNewNotifications() {
        if (!("Notification" in window) || Notification.permission !== "granted") {
            return;
        }

        try {
            const res = await fetch("/api/notifications?limit=10", { cache: "no-store" });
            if (!res.ok) return;
            const data = await res.json();

            if (data.success && Array.isArray(data.notifications)) {
                const shownIds = getShownIds();
                const unreadNotifs = data.notifications.filter(n => !n.is_read && !shownIds.includes(n.id));

                for (let n of unreadNotifs) {
                    addShownId(n.id);
                    await showLocalChromeNotification(n);
                }
            }
        } catch (e) {}
    }

    function startNotificationPoller() {
        if (pollInterval) clearInterval(pollInterval);
        checkAndDisplayNewNotifications();
        pollInterval = setInterval(checkAndDisplayNewNotifications, 10000);
    }

    // Public API
    window.RITNotifications = {
        requestPermission: requestNotificationPermission,
        syncSubscription: ensurePushSubscription,
        checkNew: checkAndDisplayNewNotifications
    };

    window.toggleWebPushSubscription = requestNotificationPermission;

    document.addEventListener("DOMContentLoaded", async () => {
        await getActiveRegistration();
        if ("Notification" in window) {
            updateNotificationUiState(Notification.permission);
            if (Notification.permission === "granted") {
                // Ensure device is subscribed with VAPID and linked to currently authenticated user
                await ensurePushSubscription();
                startNotificationPoller();
            }
        }
    });
})();
