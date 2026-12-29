"use client";

import { useEffect } from "react";

// Registers the service worker once on the client.
export default function ServiceWorker() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        // Check for a new version right away; browsers otherwise delay this,
        // leaving an installed app on the old worker after an upgrade.
        .then((reg) => reg.update())
        .catch(() => {});
    }
  }, []);
  return null;
}
