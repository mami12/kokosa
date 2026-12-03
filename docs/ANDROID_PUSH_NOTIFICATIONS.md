# Android background notifications

Kokosa uses the Web Push API. The server sends notifications for live goals, corners,
yellow cards and red cards; the Android browser does not need to keep the Kokosa page open.

## One-time server setup

Generate a persistent VAPID key pair:

\`\`\`bash
node scripts/generate-web-push-keys.mjs
\`\`\`

Set the three printed variables in the production backend environment:

- \`WEB_PUSH_VAPID_PUBLIC_KEY\`
- \`WEB_PUSH_VAPID_PRIVATE_KEY\` (keep secret; do not commit it)
- \`WEB_PUSH_VAPID_SUBJECT\` (a real mailto address or HTTPS contact URL)

Keep the same key pair across deployments. Rotating it invalidates existing browser subscriptions.
Restart/redeploy the backend after setting the variables.

## Android setup

1. Open Kokosa in Chrome on Android and sign in.
2. Tap **Aktivizo njoftimet** and allow notifications.
3. Keep Android notifications enabled for Chrome.

The service worker at \`/app/sw.js\` receives pushes while the page is closed. Push delivery
still depends on Android/Chrome background restrictions and network availability.

The app plays a short original three-note chime for these events while the page is active.
When the page is closed, Android/Chrome controls the notification sound through its notification
channel; web push cannot select or play an arbitrary music file in the background.
