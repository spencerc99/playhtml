// ABOUTME: Asks the background for one walking-record period from an extension page.
// ABOUTME: Passes on progress and the base record while cursor movement is still being read.

import browser from "webextension-polyfill";
import type {
  WalkingRecord,
  WalkingRecordPeriod,
  WalkingRecordRange,
} from "./walkingRecord";
import { walkingRecordCacheKey } from "./walkingRecordCache";

export interface WalkingRecordLoadProgress {
  completed: number;
  total: number;
  message: string;
}

export interface WalkingRecordProgressMessage {
  type: "WALKING_RECORD_PROGRESS";
  key: string;
  progress: WalkingRecordLoadProgress;
}

interface WalkingRecordResponse {
  success?: boolean;
  error?: string;
  record?: WalkingRecord;
}

export const WALKING_RECORD_LOAD_STEP_COUNT = 4;

export async function loadWalkingRecord(
  period: WalkingRecordPeriod,
  range: WalkingRecordRange,
  baseColor: string,
  onProgress: (progress: WalkingRecordLoadProgress) => void,
  onBaseRecord?: (record: WalkingRecord) => void,
): Promise<WalkingRecord> {
  const key = walkingRecordCacheKey(period, range, baseColor);
  const listener = (message: unknown) => {
    const update = message as WalkingRecordProgressMessage | undefined;
    if (update?.type === "WALKING_RECORD_PROGRESS" && update.key === key) {
      onProgress(update.progress);
    }
  };
  // Both requests join the same load in the background.
  const request = async (stage: "base" | "full"): Promise<WalkingRecord> => {
    const response = (await browser.runtime.sendMessage({
      type: "LOAD_WALKING_RECORD",
      period,
      range,
      baseColor,
      stage,
    })) as WalkingRecordResponse | undefined;
    if (!response?.success || !response.record) {
      throw new Error(
        response?.error ?? "The local activity record is unavailable.",
      );
    }
    return response.record;
  };

  browser.runtime.onMessage.addListener(listener);
  try {
    const [, record] = await Promise.all([
      request("base").then(onBaseRecord),
      request("full"),
    ]);
    return record;
  } finally {
    browser.runtime.onMessage.removeListener(listener);
  }
}
