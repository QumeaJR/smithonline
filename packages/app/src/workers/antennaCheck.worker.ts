import {
  checkAntennaMeasurements,
  type MeasurementCheck,
  type MeasurementCheckRequest,
} from '@smithonline/core';

export type CheckReply = { result: MeasurementCheck } | { error: string };
self.onmessage = ({ data }: MessageEvent<MeasurementCheckRequest>) => {
  let reply: CheckReply;
  try {
    reply = { result: checkAntennaMeasurements(data) };
  } catch (e) {
    reply = { error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(reply);
};
