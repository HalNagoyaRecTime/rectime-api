/**
 * 通知配信のチューニング値。
 *
 * 配信速度に関わる値はこのファイルに集約する。値を変えると送信時間・
 * Cloudflareの使用量・二重送信のしやすさのいずれかが変わるため、
 * 変更するときは下のコメントを確認し、イベントの日程に合わせて調整する。
 *
 * Worker設定（wrangler-*.jsonc の queues.consumers.max_concurrency）は
 * コードから参照できない。このファイルの値と組で動くため、変更時は
 * 3校分（名古屋・大阪・東京）の設定も合わせて確認する。
 */

/**
 * Queue 1メッセージに載せるキュー投入の分割単位（スケジュールID数）。
 * 旧形式のメッセージ互換のために残している。Delivery ID単位の配信では
 * NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE を使う。
 */
export const NOTIFICATION_DELIVERY_MESSAGE_SIZE = 15;

/**
 * Delivery IDをまとめて取得する1回の上限。
 * 大きくすると1メッセージあたりのD1呼び出しは減るが、1件の処理時間が延びる。
 */
export const NOTIFICATION_PUSH_DELIVERY_CANDIDATE_LIMIT = 300;

/**
 * 1つのQueueメッセージに載せるDelivery数。
 * 小さくするほど複数メッセージを並列処理できて送信は速くなるが、
 * Queueメッセージ数とWorker起動回数が増える。
 * 2,251人を1回のCronで積み切れるかは、下の
 * MAX_MESSAGES_PER_SCHEDULE_PER_CRON との組み合わせで決まる。
 */
export const NOTIFICATION_DELIVERY_DELIVERIES_PER_MESSAGE = 50;

/**
 * 1つのWorkerが同時に送信するFCMリクエスト数。
 * 上げるほど1メッセージあたりの送信は速くなるが、D1の書き込みと
 * WorkerのCPU時間が律速になる。上限はFCMのレートではなくD1側。
 */
export const NOTIFICATION_DELIVERY_MAX_CONCURRENT_FCM_REQUESTS = 25;

/**
 * 1つのCronで、1スケジュールあたりに積むメッセージ数の上限。
 * 100メッセージ × 50件 = 5,000人までを1回のCronで投入できる。
 * 2,251人 ÷ 50件 = 46メッセージなので、通常の規模は1回で収まる。
 * 小さくすると上限で切れて次のCronまで待つため、送信開始が遅れる。
 */
export const NOTIFICATION_DELIVERY_MAX_MESSAGES_PER_SCHEDULE_PER_CRON = 100;

/**
 * 1つのCronで積むメッセージ数の総上限。複数スケジュールが重なると
 * 残り枠を均等に配分するため、同時刻の予約が多いほど1件あたりは減る。
 * 500メッセージ × 50件 = 25,000人ぶん。超過分は次のCronで回収する。
 */
export const NOTIFICATION_DELIVERY_MAX_MESSAGES_PER_CRON = 500;

/**
 * sendBatch 1回にまとめるメッセージ数。
 * QueueのsendBatch上限（100メッセージ・256KB）に触れない範囲で設定する。
 */
export const NOTIFICATION_DELIVERY_QUEUE_DISPATCH_BATCH_SIZE = 40;

/**
 * Queueへ投入済みの行を、次のCronが同じIDで再投入しないための猶予。
 * この時間を過ぎても未claimの行は、Queue側でメッセージが失われたものとして
 * 再投入する。短くすると再投入が早まるが、Queue遅延中の行を二重に積みやすい。
 */
export const NOTIFICATION_DELIVERY_ENQUEUE_STALE_SECONDS = 5 * 60;

/**
 * 再送を試みる間隔。Cronの実行間隔と、Queueのretry_delay（300秒）を
 * 前提にしている。
 */
export const NOTIFICATION_DELIVERY_RETRY_DELAY_SECONDS = 5 * 60;

/**
 * 送信中の行を他のWorkerが回収できるようになるまでの時間。
 * 送信がこの時間を超えると二重送信の窓が広がるため、leaseより長くしない。
 */
export const NOTIFICATION_DELIVERY_LEASE_TIMEOUT_MS = 6 * 60 * 1000;

/**
 * 1つのCronで候補に挙げるスケジュール数。
 * 大きくすると同時刻の予約を多く拾えるが、CronのD1負荷が増える。
 */
export const NOTIFICATION_READY_SCHEDULE_CANDIDATE_LIMIT = 100;

/**
 * スケジュールごとに未送信Deliveryを取得する総件数の上限。
 * 候補の取得を打ち切るための安全弁で、通常はスケジュール単位の上限が先に効く。
 */
export const NOTIFICATION_DELIVERY_CANDIDATE_LIMIT = 5000;
