export interface IGatheringNotificationGeneratorRepository {
  findGatheringSummary(
    gatheringId: number
  ): Promise<{ gathering_time: string; gathering_name: string } | null>;
  findConfiguredGatheringIds(): Promise<number[]>;
  holdAutomaticSchedules(gatheringId: number): Promise<void>;
  clearAutomaticScheduleHold(
    gatheringId: number,
    expectedGatheringTime: string | null
  ): Promise<void>;
}
