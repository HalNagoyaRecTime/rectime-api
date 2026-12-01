import type { NotificationType } from './Notification';

// 配信のチューニング値は NotificationDeliveryPolicy.ts に集約している。
// 既存の参照を壊さないよう、ここから再エクスポートする。
export {
  NOTIFICATION_DELIVERY_CANDIDATE_LIMIT,
  NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE,
  NOTIFICATION_DELIVERY_ENQUEUE_STALE_SECONDS,
  NOTIFICATION_DELIVERY_LEASE_TIMEOUT_MS,
  NOTIFICATION_DELIVERY_MAX_CONCURRENT_FCM_REQUESTS,
  NOTIFICATION_DELIVERY_MESSAGE_SIZE,
  NOTIFICATION_DELIVERY_RETRY_DELAY_SECONDS,
  NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT,
  NOTIFICATION_READY_SCHEDULE_CANDIDATE_LIMIT,
} from './NotificationDeliveryPolicy';

export interface NotificationDeliveryMessage {
  notificationScheduleIds: number[];
  retryDeliveryIds?: number[];
  deliveryIds?: number[];
}

export interface NotificationDeliveryScheduleCandidate {
  notification_schedule_id: number;
  send_status: 'resolving' | 'sending';
}

export interface ClaimedNotificationPushDelivery {
  attempt_count: number;
  notification_push_delivery_id: number;
  notification_schedule_id: number;
  notification_id: number;
  first_attempt_at: string;
  notification_type: NotificationType;
  firebase_token_id: number;
  fcm_token: string;
  platform: 1 | 2;
  push_title: string;
  push_body: string;
  importance: 'low' | 'normal' | 'high';
}

export interface NotificationDeliveryProcessingResult {
  queued_schedule_ids: number[];
  completed_schedule_ids: number[];
  failed_schedule_ids: number[];
}

export type NotificationDeliveryWrite = {
  deliveryId: number;
  attemptCount: number;
  now: string;
} & (
  | { kind: 'sent'; messageId: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'retry'; reason: string; nextRetryAt: string }
);
