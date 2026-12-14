/* Service Worker for Web Push Notifications (Step 5.3) */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {
    title: "Order Alert",
    body: "You have a new order update.",
    url: "/orders",
    orderId: "",
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        title: typeof parsed.title === "string" && parsed.title ? parsed.title : payload.title,
        body: typeof parsed.body === "string" && parsed.body ? parsed.body : payload.body,
        url: typeof parsed.url === "string" && parsed.url ? parsed.url : "/orders",
        orderId: typeof parsed.orderId === "string" ? parsed.orderId : "",
      };
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: payload.orderId ? `order-${payload.orderId}` : "order-alert",
      data: { url: payload.url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const targetUrl =
    (event.notification.data && typeof event.notification.data.url === "string"
      ? event.notification.data.url
      : "/orders") || "/orders";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windowClients) => {
        const absoluteTarget = new URL(targetUrl, self.location.origin).href;

        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin)) {
            return client.focus().then((focused) => {
              if (focused && "navigate" in focused) {
                return focused.navigate(absoluteTarget);
              }
              return focused;
            });
          }
        }

        if (self.clients.openWindow) {
          return self.clients.openWindow(absoluteTarget);
        }
        return undefined;
      })
  );
});
