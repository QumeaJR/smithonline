import { suggestAntennaSwaps, type BenchRequest, type BenchResult } from '@smithonline/core';
export type BenchReply = { result: BenchResult } | { error: string };
self.onmessage = ({ data }: MessageEvent<BenchRequest>) => {
  let reply: BenchReply;
  try {
    reply = { result: suggestAntennaSwaps(data) };
  } catch (e) {
    reply = { error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(reply);
};
