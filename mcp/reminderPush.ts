// Server entry for import reminder pushes, bundled by `npm run build:server` to
// server/reminderPush.bundle.js (as monthlyWork.ts is). server/push.js loads it:
// the rules and words come from src/lib, so the push and the bell agree, and
// web-push is bundled in, so the server needs no new runtime dependency.
import { generateVAPIDKeys, sendNotification, type PushSubscription, type VapidDetails } from 'web-push';
import { localWall } from '../src/lib/reminders';
import { planPushes, isQuietTime, reminderInputs, type PushDevice, type PushMessage } from '../src/lib/reminderPush';
import { translations } from '../src/i18n/translations';

export { planPushes, localWall, isQuietTime };
export type { PushDevice, PushMessage };

/** The "Send testvarsel" message, in the app's language. */
export function testMessage(blob: unknown): { title: string; body: string; url: string; tag: string } {
  const d = translations[reminderInputs(blob).lang].reminders.device;
  return { title: d.testTitle, body: d.testBody, url: '/', tag: 'headroom-test' };
}

export function newVapidKeys(): { publicKey: string; privateKey: string } {
  return generateVAPIDKeys();
}

/**
 * Send one notification. Resolves to 'gone' when the push service says the
 * subscription no longer exists (404/410), so the caller can forget it.
 */
export async function sendPush(
  subscription: PushSubscription,
  message: { title: string; body: string; url: string; tag: string },
  vapid: VapidDetails,
): Promise<'ok' | 'gone'> {
  try {
    await sendNotification(subscription, JSON.stringify(message), { vapidDetails: vapid, TTL: 24 * 3600, urgency: 'normal', timeout: 15_000 });
    return 'ok';
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) return 'gone';
    throw err;
  }
}
