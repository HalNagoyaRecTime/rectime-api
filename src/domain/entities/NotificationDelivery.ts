import type { NotificationType } from './Notification';

export const NOTIFICATION_DELIVERY_MESSAGE_SIZE = 15;
export const NOTIFICATION_DELIVERY_CANDIDATE_LIMIT = 5000;
export const NOTIFICATION_DELIVERY_RETRY_DELAY_SECONDS = 5 * 60;
export const NOTIFICATION_DELIVERY_LEASE_TIMEOUT_MS = 6 * 60 * 1000;

/**
 * Queueへ投入済みの行を、次のCronが同じIDで再投入しないための猶予。
 * 送信に2分以上かかると毎分のCronが残件を積み直していたため、投入時刻を記録して除外する。
 * この時間を過ぎても未claimの行は、Queue側でメッセージが失われたものとして再投入する。
 */
export const NOTIFICATION_DELIVERY_ENQUEUE_STALE_SECONDS = 5 * 60;

export interface NotificationDeliveryMessage {
  notificationScheduleIds: number[];
  retryDeliveryIds?: number[];
  deliveryIds?: number[];
}

export const NOTIFICATION_READY_SCHEDULE_CANDIDATE_LIMIT = 100;
export const NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT = 300;

/**
 * 1つのQueueメッセージに載せるDelivery数。
 * 小さくすると複数メッセージを並列処理でき、送信時間が短くなる。
 * Worker設定の max_concurrency（自動スケール）と組で効果が出る。
 */
export const NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE = 50;

/**
 * 1つのWorkerが同時に送信するFCMリクエスト数。
 * 上げるほど1メッセージあたりの送信が速くなるが、D1の書き込みと
 * WorkerのCPU時間が律速になるため、実測しながら調整する。
 */
export const NOTIFICATION_DELIVERY_MAX_CONCURRENT_FCM_REQUESTS = 25;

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
