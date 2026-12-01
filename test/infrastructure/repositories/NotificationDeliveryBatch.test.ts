import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import type { D1Database } from '@cloudflare/workers-types';
import { createNotificationRetryService } from '../../../src/application/services/NotificationRetryService';
import { createNotificationDeliveryRepository } from '../../../src/infrastructure/repositories/NotificationDeliveryRepository';
import { FcmRequestError } from '../../../src/application/services/IFcmService';
import type {
  ClaimedNotificationPushDelivery,
  NotificationDeliveryWrite,
} from '../../../src/domain/entities/NotificationDelivery';
import type { INotificationDeliveryRepository } from '../../../src/domain/interfaces/repositories/INotificationDeliveryRepository';
import {
  NOW,
  repository,
  tokens,
  clearNotificationFixtures,
  createDeliveryFixture,
  getDelivery,
} from '../../notificationDeliveryFixtures';

describe('Push DeliveryのD1バッチ処理', () => {
  beforeEach(clearNotificationFixtures);

  it('5件のlease検証と結果保存をそれぞれ1回のRepository呼び出しにまとめる', async () => {
    const { delivery } = await createDeliveryFixture();
    const deliveries = Array.from({ length: 5 }, (_, index) => ({
      ...delivery,
      notification_push_delivery_id: index + 1000,
    })) as ClaimedNotificationPushDelivery[];
    const renewDeliveryLeases = vi.fn(async () =>
      deliveries.map(value => value.notification_push_delivery_id)
    );
    const saveClaimedDeliveryResults = vi.fn(
      async (_writes: NotificationDeliveryWrite[]) =>
        deliveries.map(() => 'sent' as const)
    );
    const sendNotificationToToken = vi.fn(async () => ({
      success: true as const,
      messageId: 'batch-ok',
    }));
    const service = createNotificationRetryService({
      notificationDeliveryRepository: {
        renewDeliveryLeases,
        saveClaimedDeliveryResults,
      } as unknown as INotificationDeliveryRepository,
      firebaseTokenRepository: { deleteById: vi.fn() },
      fcmService: { sendNotificationToToken },
    });

    expect(await service.sendClaimedDeliveries(deliveries, NOW)).toEqual(
      Array.from({ length: 5 }, () => 'sent')
    );
    expect(renewDeliveryLeases).toHaveBeenCalledOnce();
    expect(saveClaimedDeliveryResults).toHaveBeenCalledOnce();
    expect(saveClaimedDeliveryResults.mock.calls[0][0]).toHaveLength(5);
    expect(sendNotificationToToken).toHaveBeenCalledTimes(5);
  });

  it('まとめた保存に失敗したら1件ずつ保存し、送信済みの行を取りこぼさない', async () => {
    const prepared = {
      bind: vi.fn(function (this: unknown) {
        return this;
      }),
    };
    const batch = vi
      .fn()
      // まとめた保存は失敗する。
      .mockRejectedValueOnce(new Error('batch failed'))
      // 1件ずつの保存は成功する。
      .mockImplementation(async (statements: unknown[]) =>
        statements.map(() => ({ results: [], meta: { changes: 1 } }))
      );
    const db = {
      prepare: vi.fn(() => prepared),
      batch,
    } as unknown as D1Database;
    const repo = createNotificationDeliveryRepository(db);
    const writes: NotificationDeliveryWrite[] = [
      {
        deliveryId: 1,
        attemptCount: 1,
        now: NOW.toISOString(),
        kind: 'sent',
        messageId: 'a',
      },
      {
        deliveryId: 2,
        attemptCount: 1,
        now: NOW.toISOString(),
        kind: 'sent',
        messageId: 'b',
      },
    ];

    // 失敗した行を送信済みにしないため、保存できた行の結果を返す。
    expect(await repo.saveClaimedDeliveryResults(writes)).toEqual([
      'sent',
      'sent',
    ]);
    // まとめ(1回) + 1件ずつ(2回)
    expect(batch).toHaveBeenCalledTimes(3);
  });

  it('実D1でFCM送信結果を保存する', async () => {
    const { delivery } = await createDeliveryFixture();
    const service = createNotificationRetryService({
      notificationDeliveryRepository: repository,
      firebaseTokenRepository: tokens,
      fcmService: {
        sendNotificationToToken: vi.fn(async () => ({
          success: true as const,
          messageId: 'batch-sent',
        })),
      },
    });

    expect(await service.sendClaimedDeliveries([delivery], NOW)).toEqual([
      'sent',
    ]);
    expect(
      await getDelivery(delivery.notification_push_delivery_id)
    ).toMatchObject({
      status: 'sent',
      fcm_message_id: 'batch-sent',
    });
  });

  it('FCMの一時失敗はretry_waitとして結果を保存する', async () => {
    const { delivery } = await createDeliveryFixture();
    const service = createNotificationRetryService({
      notificationDeliveryRepository: repository,
      firebaseTokenRepository: tokens,
      fcmService: {
        sendNotificationToToken: vi.fn(async () => {
          throw new FcmRequestError(503, 'UNAVAILABLE', '一時失敗');
        }),
      },
    });

    expect(await service.sendClaimedDeliveries([delivery], NOW)).toEqual([
      'retry_wait',
    ]);
    expect(
      await getDelivery(delivery.notification_push_delivery_id)
    ).toMatchObject({
      status: 'retry_wait',
      next_retry_at: new Date(NOW.getTime() + 10_000).toISOString(),
    });
  });

  it('停止済みScheduleはleaseを取得できず送信しない', async () => {
    const { delivery, scheduleId } = await createDeliveryFixture();
    await env.DB.prepare(
      "UPDATE notification_schedules SET send_status = 'stopped' WHERE notification_schedule_id = ?"
    )
      .bind(scheduleId)
      .run();
    const sendNotificationToToken = vi.fn();
    const service = createNotificationRetryService({
      notificationDeliveryRepository: repository,
      firebaseTokenRepository: tokens,
      fcmService: { sendNotificationToToken },
    });

    expect(await service.sendClaimedDeliveries([delivery], NOW)).toEqual([
      'superseded',
    ]);
    expect(sendNotificationToToken).not.toHaveBeenCalled();
  });
});
