import { describe, expect, it, vi } from 'vitest';
import { createNotificationDeliveryService } from '../../../src/application/services/NotificationDeliveryService';
import type { INotificationRetryService } from '../../../src/application/services/INotificationRetryService';
import {
  NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT,
  type ClaimedNotificationPushDelivery,
  type NotificationDeliveryMessage,
} from '../../../src/domain/entities/NotificationDelivery';
import type { INotificationDeliveryRepository } from '../../../src/domain/interfaces/repositories/INotificationDeliveryRepository';

const NOW = new Date('2026-11-19T00:00:00.000Z');

function createHarness(count: number) {
  const pending = new Set(
    Array.from({ length: count }, (_, index) => index + 1)
  );
  const sending = new Set<number>();
  const sent = new Set<number>();
  const enqueuedAt = new Map<number, number>();
  const messages: NotificationDeliveryMessage[] = [];
  const enqueueMany = vi.fn(async (batch: NotificationDeliveryMessage[]) => {
    messages.push(...batch);
  });
  const completeScheduleIfDone = vi.fn(
    async () => pending.size === 0 && sending.size === 0
  );
  const repo = {
    findReadySchedules: vi.fn(async () => [
      { notification_schedule_id: 1, send_status: 'sending' as const },
    ]),
    hasPendingDeliveries: vi.fn(async () => pending.size > 0),
    findPendingDeliveryIds: vi.fn(
      async (
        _scheduleIds: number[],
        limit: number,
        _manualOnly?: boolean,
        afterId = 0,
        enqueuedBefore?: string
      ) => {
        const before = enqueuedBefore ? Date.parse(enqueuedBefore) : undefined;
        return [...pending]
          .filter(id => id > afterId)
          .filter(id => {
            const at = enqueuedAt.get(id);
            if (at === undefined) return true;
            return before === undefined ? true : at <= before;
          })
          .slice(0, limit);
      }
    ),
    markDeliveriesEnqueued: vi.fn(
      async (ids: number[], now: string, enqueuedBefore: string) => {
        const nowMs = Date.parse(now);
        const before = Date.parse(enqueuedBefore);
        return ids.filter(id => {
          if (!pending.has(id)) return false;
          const at = enqueuedAt.get(id);
          if (at !== undefined && at > before) return false;
          enqueuedAt.set(id, nowMs);
          return true;
        });
      }
    ),
    clearEnqueuedDeliveries: vi.fn(async (ids: number[]) => {
      for (const id of ids) enqueuedAt.delete(id);
    }),
    claimPendingDeliveries: vi.fn(async (ids: number[]) => {
      const claimed = ids.filter(id => pending.delete(id));
      for (const id of claimed) sending.add(id);
      return claimed.map(id => ({
        notification_push_delivery_id: id,
        notification_schedule_id: 1,
      })) as ClaimedNotificationPushDelivery[];
    }),
    markPendingDeliveriesWithoutTokenFailed: vi.fn(async () => 0),
    completeScheduleIfDone,
  } as unknown as INotificationDeliveryRepository;
  const retry = {
    sendClaimedDeliveries: vi.fn(
      async (deliveries: ClaimedNotificationPushDelivery[]) => {
        for (const delivery of deliveries) {
          sending.delete(delivery.notification_push_delivery_id);
          sent.add(delivery.notification_push_delivery_id);
        }
        return deliveries.map(() => 'sent' as const);
      }
    ),
  } as unknown as INotificationRetryService;
  const service = createNotificationDeliveryService({
    notificationDeliveryRepository: repo,
    notificationRetryService: retry,
    notificationDeliveryQueue: { enqueueMany },
    firebaseTokenRepository: { deleteById: vi.fn() },
    fcmService: { sendNotificationToToken: vi.fn() },
  });
  return {
    service,
    repo,
    pending,
    sending,
    sent,
    enqueuedAt,
    messages,
    enqueueMany,
    completeScheduleIfDone,
  };
}

describe('Delivery IDによる並列Queue配送', () => {
  it('1,000件を50件ずつ20メッセージへ分割して1回のCronで投入する', async () => {
    const h = createHarness(1000);
    const result = await h.service.enqueueReadySchedules(NOW);
    expect(result.queued_schedule_ids).toEqual([1]);
    expect(h.messages.map(message => message.deliveryIds?.length)).toEqual(
      Array.from({ length: 20 }, () => 50)
    );
    expect(
      h.messages.every(message => message.notificationScheduleIds.length === 0)
    ).toBe(true);
    const ids = h.messages.flatMap(message => message.deliveryIds ?? []);
    expect(new Set(ids).size).toBe(1000);
    expect(ids).toEqual(Array.from({ length: 1000 }, (_, index) => index + 1));
    expect(h.enqueueMany).toHaveBeenCalledOnce();
  });

  it('1回のCronのメッセージ上限を超える件数は、次のCronで回収する', async () => {
    const h = createHarness(10_000);
    await h.service.enqueueReadySchedules(NOW);
    // 1メッセージ50件 × 上限100メッセージ = 5,000件までを1回で積む。
    expect(h.messages).toHaveLength(100);
    expect(
      h.messages.flatMap(message => message.deliveryIds ?? [])
    ).toHaveLength(5_000);
    // sendBatchは40メッセージ単位なので100メッセージは3回に分かれる。
    expect(h.enqueueMany).toHaveBeenCalledTimes(3);
  });

  it('50件に満たない端数は、最後の1メッセージにまとめて投入する', async () => {
    const h = createHarness(120);
    await h.service.enqueueReadySchedules(NOW);
    expect(h.messages.map(message => message.deliveryIds?.length)).toEqual([
      50, 50, 20,
    ]);
  });

  it('通知をまたいで50件ずつ詰め、1990人と510人を50メッセージにする', async () => {
    const layout = [
      { scheduleId: 1, count: 1990 },
      { scheduleId: 2, count: 510 },
    ];
    const scheduleById = new Map<number, number>();
    const pending = new Set<number>();
    let nextId = 1;
    for (const { scheduleId, count } of layout) {
      for (let index = 0; index < count; index++) {
        scheduleById.set(nextId, scheduleId);
        pending.add(nextId);
        nextId++;
      }
    }
    const enqueuedAt = new Map<number, number>();
    const messages: NotificationDeliveryMessage[] = [];
    const repo = {
      findReadySchedules: vi.fn(async () =>
        layout.map(({ scheduleId }) => ({
          notification_schedule_id: scheduleId,
          send_status: 'sending' as const,
        }))
      ),
      hasPendingDeliveries: vi.fn(async (scheduleId: number) =>
        [...pending].some(id => scheduleById.get(id) === scheduleId)
      ),
      findPendingDeliveryIds: vi.fn(
        async (
          scheduleIds: number[],
          limit: number,
          _manualOnly?: boolean,
          afterId = 0,
          enqueuedBefore?: string
        ) => {
          const before = enqueuedBefore
            ? Date.parse(enqueuedBefore)
            : undefined;
          return [...pending]
            .filter(id => scheduleById.get(id) === scheduleIds[0])
            .filter(id => id > afterId)
            .filter(id => {
              const at = enqueuedAt.get(id);
              if (at === undefined) return true;
              return before === undefined ? true : at <= before;
            })
            .slice(0, limit);
        }
      ),
      markDeliveriesEnqueued: vi.fn(
        async (ids: number[], now: string, enqueuedBefore: string) => {
          const nowMs = Date.parse(now);
          const before = Date.parse(enqueuedBefore);
          return ids.filter(id => {
            if (!pending.has(id)) return false;
            const at = enqueuedAt.get(id);
            if (at !== undefined && at > before) return false;
            enqueuedAt.set(id, nowMs);
            return true;
          });
        }
      ),
      clearEnqueuedDeliveries: vi.fn(async (ids: number[]) => {
        for (const id of ids) enqueuedAt.delete(id);
      }),
      completeScheduleIfDone: vi.fn(async () => false),
      markPendingDeliveriesWithoutTokenFailed: vi.fn(async () => 0),
      claimPendingDeliveries: vi.fn(async () => []),
    } as unknown as INotificationDeliveryRepository;
    const service = createNotificationDeliveryService({
      notificationDeliveryRepository: repo,
      notificationRetryService: {
        sendClaimedDeliveries: vi.fn(async () => []),
      } as unknown as INotificationRetryService,
      notificationDeliveryQueue: {
        enqueueMany: vi.fn(async (batch: NotificationDeliveryMessage[]) => {
          messages.push(...batch);
        }),
      },
      firebaseTokenRepository: { deleteById: vi.fn() },
      fcmService: { sendNotificationToToken: vi.fn() },
    });

    await service.enqueueReadySchedules(NOW);

    expect(messages).toHaveLength(50);
    expect(messages.every(message => message.deliveryIds?.length === 50)).toBe(
      true
    );
    const ids = messages.flatMap(message => message.deliveryIds ?? []);
    expect(ids).toHaveLength(2500);
    expect(ids.filter(id => scheduleById.get(id) === 1)).toHaveLength(1990);
    expect(ids.filter(id => scheduleById.get(id) === 2)).toHaveLength(510);
    // 通知の境目をまたぐメッセージが1件だけできる。
    const mixed = messages.filter(message => {
      const schedules = new Set(
        (message.deliveryIds ?? []).map(id => scheduleById.get(id))
      );
      return schedules.size > 1;
    });
    expect(mixed).toHaveLength(1);
  });

  it('並列処理とメッセージ重複でも各Deliveryを一度だけclaimする', async () => {
    const h = createHarness(1000);
    await h.service.enqueueReadySchedules(NOW);
    const batches = h.messages.map(message => message.deliveryIds ?? []);
    await Promise.all(
      [...batches, batches[0]].map(ids =>
        h.service.sendQueuedDeliveryIds(ids, NOW)
      )
    );
    expect(h.sent.size).toBe(1000);
    expect(h.pending.size).toBe(0);
    expect(h.sending.size).toBe(0);
    expect(h.completeScheduleIfDone).toHaveBeenCalled();
  });

  it('Queue登録失敗後は次のCronで同じ未送信分を回収できる', async () => {
    const h = createHarness(301);
    h.enqueueMany.mockRejectedValueOnce(new Error('Queue unavailable'));
    await expect(h.service.enqueueReadySchedules(NOW)).rejects.toThrow(
      'Queue unavailable'
    );
    expect(h.pending.size).toBe(301);
    await h.service.enqueueReadySchedules(NOW);
    expect(h.enqueueMany).toHaveBeenCalledTimes(2);
    expect(h.messages.map(message => message.deliveryIds?.length)).toEqual([
      50, 50, 50, 50, 50, 50, 1,
    ]);
  });

  it('300件の送信権を失ったときはFCM送信しない', async () => {
    const h = createHarness(NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT);
    vi.mocked(h.repo.claimPendingDeliveries).mockResolvedValue([]);
    const ids = Array.from(
      { length: NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT },
      (_, index) => index + 1
    );
    expect(await h.service.sendQueuedDeliveryIds(ids, NOW)).toEqual({
      claimed: 0,
      sent: 0,
      failed: 0,
    });
    expect(h.pending.size).toBe(300);
    expect(h.sent.size).toBe(0);
  });

  it('多数のScheduleが重なっても全ScheduleのDeliveryを投入し、取りこぼさない', async () => {
    const h = createHarness(1000);
    vi.mocked(h.repo.findReadySchedules).mockResolvedValue(
      Array.from({ length: 100 }, (_, index) => ({
        notification_schedule_id: index + 1,
        send_status: 'sending' as const,
      }))
    );
    vi.mocked(h.repo.findPendingDeliveryIds).mockImplementation(
      async (ids: number[]) => [ids[0]]
    );
    await h.service.enqueueReadySchedules(NOW);
    // 各Schedule 1件ずつ、合計100件を50件ずつに詰めるため2メッセージになる。
    expect(h.messages).toHaveLength(2);
    const ids = h.messages.flatMap(message => message.deliveryIds ?? []);
    expect(ids).toEqual(Array.from({ length: 100 }, (_, index) => index + 1));
    expect(h.enqueueMany).toHaveBeenCalledOnce();
  });

  it('送信が終わらない間に走る2分目・3分目のCronは同じ行を積み直さない', async () => {
    const h = createHarness(1000);
    await h.service.enqueueReadySchedules(NOW);
    const firstMessageCount = h.messages.length;
    expect(firstMessageCount).toBe(20);

    // claimが進まないまま、次の分のCronが走る。
    await h.service.enqueueReadySchedules(new Date(NOW.getTime() + 60_000));
    await h.service.enqueueReadySchedules(new Date(NOW.getTime() + 120_000));

    expect(h.messages).toHaveLength(firstMessageCount);
    expect(h.enqueueMany).toHaveBeenCalledOnce();
    const ids = h.messages.flatMap(message => message.deliveryIds ?? []);
    expect(new Set(ids).size).toBe(1000);
  });

  it('猶予を過ぎても未claimの行は、Queue消失に備えて再投入する', async () => {
    const h = createHarness(1000);
    await h.service.enqueueReadySchedules(NOW);
    const firstMessageCount = h.messages.length;

    await h.service.enqueueReadySchedules(
      new Date(NOW.getTime() + 5 * 60 * 1000 + 1_000)
    );

    expect(h.messages).toHaveLength(firstMessageCount * 2);
    const ids = h.messages.map(message => message.deliveryIds?.length);
    expect(ids).toEqual([
      ...Array.from({ length: 20 }, () => 50),
      ...Array.from({ length: 20 }, () => 50),
    ]);
  });
});
