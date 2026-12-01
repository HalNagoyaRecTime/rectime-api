import {
  NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE,
  NOTIFICATION_DELIVERY_ENQUEUE_STALE_SECONDS,
  NOTIFICATION_DELIVERY_MAX_CONCURRENT_FCM_REQUESTS,
  NOTIFICATION_DELIVERY_MESSAGE_SIZE,
  NOTIFICATION_READY_SCHEDULE_CANDIDATE_LIMIT,
  NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT,
  type NotificationDeliveryMessage,
  type NotificationDeliveryProcessingResult,
} from '../../domain/entities/NotificationDelivery';
import {
  NOTIFICATION_DELIVERY_MAX_DELIVERIES_PER_SCHEDULE_PER_CRON,
  NOTIFICATION_DELIVERY_MAX_MESSAGES_PER_CRON,
  NOTIFICATION_DELIVERY_QUEUE_DISPATCH_BATCH_SIZE,
} from '../../domain/entities/NotificationDeliveryPolicy';
import { createNotificationRetryService } from './NotificationRetryService';
import type { INotificationRetryService } from './INotificationRetryService';
import type { INotificationDeliveryRepository } from '../../domain/interfaces/repositories/INotificationDeliveryRepository';
import type { IFirebaseTokenRepository } from '../../domain/interfaces/repositories/IFirebaseTokenRepository';
import type { INotificationDeliveryQueue } from '../../domain/interfaces/queues/INotificationDeliveryQueue';
import type { IFcmService } from './IFcmService';
import type { INotificationDeliveryService } from './INotificationDeliveryService';

const TOKEN_REMOVED_BEFORE_DELIVERY_REASON =
  'Firebase token was removed before delivery';

export function createNotificationDeliveryService(deps: {
  notificationRetryService?: INotificationRetryService;
  notificationDeliveryRepository: INotificationDeliveryRepository;
  firebaseTokenRepository: Pick<IFirebaseTokenRepository, 'deleteById'>;
  notificationDeliveryQueue: INotificationDeliveryQueue;
  fcmService: IFcmService;
  ensureConfigured?: () => Promise<void>;
}): INotificationDeliveryService {
  const {
    notificationDeliveryRepository,
    notificationDeliveryQueue,
    ensureConfigured = async () => {},
  } = deps;
  const retryService =
    deps.notificationRetryService ?? createNotificationRetryService(deps);
  const failPendingDeliveriesWithoutToken = (scheduleId: number, now: string) =>
    notificationDeliveryRepository.markPendingDeliveriesWithoutTokenFailed(
      scheduleId,
      TOKEN_REMOVED_BEFORE_DELIVERY_REASON,
      now
    );

  const processDeliveryIds = async (
    deliveryIds: number[],
    clock: () => Date,
    manualOnly?: boolean
  ) => {
    let claimed = 0;
    let sent = 0;
    let failed = 0;
    const scheduleIds = new Set<number>();
    // leaseは5件単位で取得して送信直前に更新する。
    for (
      let offset = 0;
      offset < deliveryIds.length;
      offset += NOTIFICATION_DELIVERY_MAX_CONCURRENT_FCM_REQUESTS
    ) {
      const current = clock();
      const deliveries =
        await notificationDeliveryRepository.claimPendingDeliveries(
          deliveryIds.slice(
            offset,
            offset + NOTIFICATION_DELIVERY_MAX_CONCURRENT_FCM_REQUESTS
          ),
          current.toISOString(),
          manualOnly
        );
      claimed += deliveries.length;
      for (const delivery of deliveries) {
        scheduleIds.add(delivery.notification_schedule_id);
      }
      const outcomes = await retryService.sendClaimedDeliveries(
        deliveries,
        current
      );
      for (const outcome of outcomes) {
        if (outcome === 'sent') sent++;
        if (outcome === 'failed') failed++;
      }
    }
    return { claimed, sent, failed, scheduleIds };
  };

  const completeSchedulesIfReady = async (
    scheduleIds: Iterable<number>,
    nowIso: string
  ) => {
    let failed = 0;
    for (const scheduleId of scheduleIds) {
      if (
        !(await notificationDeliveryRepository.hasPendingDeliveries(scheduleId))
      ) {
        failed += await failPendingDeliveriesWithoutToken(scheduleId, nowIso);
        await notificationDeliveryRepository.completeScheduleIfDone(
          scheduleId,
          nowIso
        );
      }
    }
    return failed;
  };

  return {
    async enqueueReadySchedules(now = new Date(), options) {
      // 配信をclaimする前に検証し、設定不備で未送信データを失敗確定にしない。
      await ensureConfigured();
      const nowIso = now.toISOString();
      const candidates =
        await notificationDeliveryRepository.findReadySchedules(
          nowIso,
          NOTIFICATION_READY_SCHEDULE_CANDIDATE_LIMIT,
          options?.manualOnly
        );
      const result: NotificationDeliveryProcessingResult = {
        queued_schedule_ids: [],
        completed_schedule_ids: [],
        failed_schedule_ids: [],
      };
      const messages: NotificationDeliveryMessage[] = [];
      // 投入済みとして記録したID。Queue投入に失敗したら記録を戻し、次のCronで回収できるようにする。
      const markedDeliveryIds: number[] = [];

      // ① 通知ごとに準備する。対象者の確定と、送るものが無い通知の完了は通知単位でしかできない。
      const deliverableScheduleIds: number[] = [];
      for (const candidate of candidates) {
        const scheduleId = candidate.notification_schedule_id;
        try {
          if (candidate.send_status === 'resolving') {
            try {
              const completedImmediately =
                await notificationDeliveryRepository.prepareResolvedSchedule(
                  scheduleId,
                  nowIso
                );
              if (completedImmediately) {
                result.completed_schedule_ids.push(scheduleId);
                continue;
              }
            } catch (error) {
              const reason =
                error instanceof Error ? error.message : String(error);
              try {
                await notificationDeliveryRepository.markScheduleFailed(
                  scheduleId,
                  reason,
                  nowIso
                );
              } catch (failureError) {
                console.error(
                  '[NOTIFICATION_DELIVERY] Schedule失敗状態を保存できませんでした',
                  {
                    scheduleId,
                    error:
                      failureError instanceof Error
                        ? failureError.message
                        : String(failureError),
                  }
                );
              }
              throw error;
            }
          }
          if (
            await notificationDeliveryRepository.hasPendingDeliveries(
              scheduleId
            )
          ) {
            deliverableScheduleIds.push(scheduleId);
          } else {
            await failPendingDeliveriesWithoutToken(scheduleId, nowIso);
            if (
              await notificationDeliveryRepository.completeScheduleIfDone(
                scheduleId,
                nowIso
              )
            ) {
              result.completed_schedule_ids.push(scheduleId);
            }
          }
        } catch (error) {
          console.error('[NOTIFICATION_DELIVERY] Schedule処理に失敗しました', {
            scheduleId,
            error: error instanceof Error ? error.message : String(error),
          });
          result.failed_schedule_ids.push(scheduleId);
        }
      }

      // ② 送るものを通知をまたいで50件ずつ詰める。端数は次の通知の先頭で埋める。
      // 投入済みの行を次のCronが拾わないよう、Queue遅延と再配信を吸収する猶予を持たせる。
      const enqueuedBefore = new Date(
        now.getTime() - NOTIFICATION_DELIVERY_ENQUEUE_STALE_SECONDS * 1000
      ).toISOString();
      const deliveryBuffer: number[] = [];
      const enqueuedScheduleIds = new Set<number>();
      const emitFullMessages = () => {
        while (
          deliveryBuffer.length >=
            NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE &&
          messages.length < NOTIFICATION_DELIVERY_MAX_MESSAGES_PER_CRON
        ) {
          messages.push({
            notificationScheduleIds: [],
            deliveryIds: deliveryBuffer.splice(
              0,
              NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE
            ),
          });
        }
      };

      for (const scheduleId of deliverableScheduleIds) {
        if (messages.length >= NOTIFICATION_DELIVERY_MAX_MESSAGES_PER_CRON)
          break;
        let afterId = 0;
        let fetched = 0;
        while (
          fetched <
            NOTIFICATION_DELIVERY_MAX_DELIVERIES_PER_SCHEDULE_PER_CRON &&
          messages.length < NOTIFICATION_DELIVERY_MAX_MESSAGES_PER_CRON
        ) {
          try {
            const candidateIds =
              await notificationDeliveryRepository.findPendingDeliveryIds(
                [scheduleId],
                NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE,
                options?.manualOnly,
                afterId,
                enqueuedBefore
              );
            if (candidateIds.length === 0) break;
            // 投入済みとして記録できた行だけを積み、Cronが同じ行を二重投入しないようにする。
            const deliveryIds =
              await notificationDeliveryRepository.markDeliveriesEnqueued(
                candidateIds,
                nowIso,
                enqueuedBefore
              );
            afterId = candidateIds[candidateIds.length - 1];
            if (deliveryIds.length === 0) break;
            deliveryBuffer.push(...deliveryIds);
            markedDeliveryIds.push(...deliveryIds);
            enqueuedScheduleIds.add(scheduleId);
            fetched += deliveryIds.length;
            emitFullMessages();
            if (
              candidateIds.length < NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE
            )
              break;
          } catch (error) {
            console.error(
              '[NOTIFICATION_DELIVERY] Deliveryの投入準備に失敗しました',
              {
                scheduleId,
                error: error instanceof Error ? error.message : String(error),
              }
            );
            result.failed_schedule_ids.push(scheduleId);
            break;
          }
        }
      }

      // 端数も投入する。ここで積まないと、記録だけが残り5分間送られない。
      if (deliveryBuffer.length > 0) {
        messages.push({
          notificationScheduleIds: [],
          deliveryIds: deliveryBuffer,
        });
      }
      result.queued_schedule_ids = [...enqueuedScheduleIds];

      try {
        for (
          let offset = 0;
          offset < messages.length;
          offset += NOTIFICATION_DELIVERY_QUEUE_DISPATCH_BATCH_SIZE
        ) {
          await notificationDeliveryQueue.enqueueMany(
            messages.slice(
              offset,
              offset + NOTIFICATION_DELIVERY_QUEUE_DISPATCH_BATCH_SIZE
            )
          );
        }
      } catch (error) {
        // 投入できなかった行を次のCronで回収できるよう、投入済みの記録を戻す。
        try {
          await notificationDeliveryRepository.clearEnqueuedDeliveries(
            markedDeliveryIds,
            nowIso
          );
        } catch (revertError) {
          console.error(
            '[NOTIFICATION_DELIVERY] 投入済みの記録を戻せませんでした',
            {
              deliveryCount: markedDeliveryIds.length,
              error:
                revertError instanceof Error
                  ? revertError.message
                  : String(revertError),
            }
          );
        }
        throw error;
      }
      return result;
    },

    async sendQueuedDeliveryIds(deliveryIds, now, options) {
      const clock = now ? () => now : () => new Date();
      const nowIso = clock().toISOString();
      // QueueにあるIDを信用せず、再度DB側のstatus・Scheduleを原子的に検証する。
      await ensureConfigured();
      const uniqueIds = [...new Set(deliveryIds)]
        .filter(id => Number.isSafeInteger(id) && id > 0)
        .slice(0, NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT);
      const processed = await processDeliveryIds(
        uniqueIds,
        clock,
        options?.manualOnly
      );
      const failed =
        processed.failed +
        (await completeSchedulesIfReady(processed.scheduleIds, nowIso));
      return { claimed: processed.claimed, sent: processed.sent, failed };
    },

    async sendQueuedNotifications(notificationScheduleIds, now, options) {
      // デプロイ前に積まれた旧形式のScheduleメッセージも引き続き処理する。
      const clock = now ? () => now : () => new Date();
      const nowIso = clock().toISOString();
      await ensureConfigured();
      const scheduleIds = [...new Set(notificationScheduleIds)]
        .filter(id => Number.isSafeInteger(id) && id > 0)
        .slice(0, NOTIFICATION_DELIVERY_MESSAGE_SIZE);
      const deliveryIds =
        await notificationDeliveryRepository.findPendingDeliveryIds(
          scheduleIds,
          NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT,
          options?.manualOnly
        );
      const processed = await processDeliveryIds(
        deliveryIds,
        clock,
        options?.manualOnly
      );
      const failed =
        processed.failed +
        (await completeSchedulesIfReady(scheduleIds, nowIso));
      return { claimed: processed.claimed, sent: processed.sent, failed };
    },
  };
}
