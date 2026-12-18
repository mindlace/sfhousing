// Thin shell: the work is createHistoryHost's (host.ts, tested in Node).
import { createHistoryHost } from './host';
import type { FromWorker, ToWorker } from './protocol';

interface Scope {
  postMessage(msg: FromWorker, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}
const scope = self as unknown as Scope;

const host = createHistoryHost({
  fetch: (input, init) => fetch(input, init),
  post: (msg, transfer) => scope.postMessage(msg, transfer)
});
scope.onmessage = (e) => void host.handle(e.data);
