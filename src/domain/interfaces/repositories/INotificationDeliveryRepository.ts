import type {
  ClaimedNotificationPushDelivery,
  NotificationDeliveryWrite,
  NotificationDeliveryScheduleCandidate,
} from '../../entities/NotificationDelivery';

export interface INotificationDeliveryRepository {
  findReadySchedules(
    now: string,
    limit: number,
    manualOnly?: boolean
  ): Promise<NotificationDeliveryScheduleCandidate[]>;
  prepareResolvedSchedule(scheduleId: number, now: string): Promise<boolean>;
  hasPendingDeliveries(scheduleId: number): Promise<boolean>;
  markPendingDeliveriesWithoutTokenFailed(
    scheduleId: number,
    reason: string,
    now: string
  ): Promise<number>;
  findPendingDeliveryIds(
    scheduleIds: number[],
    limit: number,
    manualOnly?: boolean,
    afterId?: number,
    enqueuedBefore?: string
  ): Promise<number[]>;
  /**
   * 未送信行を「Queueへ投入済み」として記録し、実際に記録できたIDだけ返す。
   * 同時に走ったCronが同じ行を二重に積まないよう、遷移に成功した行だけを投入対象にする。
   */
  markDeliveriesEnqueued(
    deliveryIds: number[],
    now: string,
    enqueuedBefore: string
  ): Promise<number[]>;
  /** Queueへ投入できなかった行の記録を戻し、次のCronで再投入できるようにする。 */
  clearEnqueuedDeliveries(deliveryIds: number[], now: string): Promise<void>;
  claimPendingDeliveries(
    deliveryIds: number[],
    now: string,
    manualOnly?: boolean
  ): Promise<ClaimedNotificationPushDelivery[]>;
  claimRetryDeliveries(
    now: string,
    staleBefore: string,
    limit: number,
    deliveryIds?: number[]
  ): Promise<ClaimedNotificationPushDelivery[]>;
  findDueRetryDeliveryIds(
    now: string,
    staleBefore: string,
    afterId: number,
    limit: number
  ): Promise<number[]>;
  renewDeliveryLeases(
    deliveries: { deliveryId: number; attemptCount: number }[],
    now: string,
    staleBefore: string
  ): Promise<number[]>;
  renewDeliveryLease(
    deliveryId: number,
    attemptCount: number,
    now: string,
    staleBefore: string
  ): Promise<boolean>;
  retireUnsendableDeliveries(
    now: string,
    staleBefore: string,
    maxAttempts: number
  ): Promise<number[]>;
  saveClaimedDeliveryResults(
    writes: NotificationDeliveryWrite[]
  ): Promise<('sent' | 'failed' | 'retry_wait' | 'stopped' | 'superseded')[]>;
  saveRetry(
    deliveryId: number,
    attemptCount: number,
    reason: string,
    nextRetryAt: string,
    now: string
  ): Promise<'retry_wait' | 'stopped' | 'failed' | 'superseded'>;
  markSent(
    deliveryId: number,
    messageId: string,
    now: string,
    attemptCount?: number
  ): Promise<boolean>;
  markFailed(
    deliveryId: number,
    reason: string,
    now: string,
    attemptCount?: number
  ): Promise<boolean>;
  completeScheduleIfDone(scheduleId: number, now: string): Promise<boolean>;
  markScheduleFailed(
    scheduleId: number,
    reason: string,
    now: string
  ): Promise<boolean>;
}
