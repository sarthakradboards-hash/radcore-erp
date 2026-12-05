// The phone alert's service worker (RAD-182): shows the push the server sent (only "New job" and the Service No) and opens
// the technician's jobs when it is tapped. It caches nothing and touches no page.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // A body that isn't JSON still rings, with the default words.
  }
  event.waitUntil(self.registration.showNotification(data.title || 'New job', { body: data.body || '', tag: 'new-job' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/service/my-jobs'));
});
