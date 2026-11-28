/**
 * RIT Transport Management System - Chrome Push Notifications Client
 * Manages Service Worker registration, permission requests, device subscription,
 * and reliable Chrome browser notifications for Admin Notices, Driver Alerts, and Incharge Alerts.
 */

(function () {
    let swRegistration = null;
    let pollInterval = null;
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
                // Keep only the last 200 IDs to conserve storage
                if (list.length > 200) list.shift();
                localStorage.setItem(SHOWN_NOTIFS_KEY, JSON.stringify(list));
            }
        } catch (e) {}
    }

    async function registerServiceWorker() {
        if (!("serviceWorker" in navigator) || !("Notification" in window)) {
            console.log("Service Worker or Notifications not supported in this browser.");
            return null;
        }

        try {
            const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
            swRegistration = reg;
            console.log("RIT Transport Service Worker registered:", reg.scope);
            return reg;
        } catch (err) {
            console.warn("Service Worker registration failed:", err);
            return null;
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
            await syncPushSubscriptionToServer();
            showLocalChromeNotification({
                id: "welcome-" + Date.now(),
                title: "🔔 RIT Transport Notifications Enabled",
                message: "You will now receive Chrome notifications for transport notices, driver alerts, and bus updates.",
                url: window.location.pathname
            });
            startNotificationPoller();
        }
        return perm;
    }

    async function syncPushSubscriptionToServer() {
        try {
            let subData = {
                userAgent: navigator.userAgent,
                permission: Notification.permission,
                platform: navigator.platform,
                timestamp: Date.now()
            };

            if (swRegistration && "pushManager" in swRegistration) {
                try {
                    const existingSub = await swRegistration.pushManager.getSubscription();
                    if (existingSub) {
                        subData.subscription = existingSub.toJSON();
                    }
                } catch (e) {}
            }

            await fetch("/api/push/subscribe", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(subData)
            });
        } catch (e) {
            console.warn("Error syncing push subscription:", e);
        }
    }

    function updateNotificationUiState(perm) {
        const btn = document.getElementById("btnTogglePush");
        if (btn) {
            if (perm === "granted") {
                btn.textContent = "🔔 Notifications Active ✓";
                btn.style.background = "#16a34a";
                btn.style.color = "#ffffff";
                btn.title = "Chrome notifications are enabled.";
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
        }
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

        if (swRegistration && swRegistration.showNotification) {
            try {
                await swRegistration.showNotification(title, options);
                return;
            } catch (e) {}
        }

        // Fallback to standard Window Notification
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
        } catch (e) {
            // Silently ignore network failures during background sync
        }
    }

    function startNotificationPoller() {
        if (pollInterval) clearInterval(pollInterval);
        // Check immediately, then poll every 10 seconds
        checkAndDisplayNewNotifications();
        pollInterval = setInterval(checkAndDisplayNewNotifications, 10000);
    }

    // Public API on window
    window.RITNotifications = {
        requestPermission: requestNotificationPermission,
        syncSubscription: syncPushSubscriptionToServer,
        checkNew: checkAndDisplayNewNotifications
    };

    // Global override for existing toggleWebPushSubscription in portals
    window.toggleWebPushSubscription = requestNotificationPermission;

    document.addEventListener("DOMContentLoaded", async () => {
        await registerServiceWorker();
        if ("Notification" in window) {
            updateNotificationUiState(Notification.permission);
            if (Notification.permission === "granted") {
                startNotificationPoller();
            }
        }
    });
})();
