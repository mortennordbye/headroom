// web-push 4 ships no types. Only what mcp/reminderPush.ts uses.
declare module 'web-push' {
  export interface PushSubscription { endpoint: string; keys: { p256dh: string; auth: string } }
  export interface VapidDetails { subject: string; publicKey: string; privateKey: string }
  export interface SendResult { statusCode: number; body: string; headers: Record<string, string> }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: PushSubscription,
    payload: string,
    options: { vapidDetails: VapidDetails; TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string; timeout?: number },
  ): Promise<SendResult>;
  export class WebPushError extends Error { statusCode: number }
}
