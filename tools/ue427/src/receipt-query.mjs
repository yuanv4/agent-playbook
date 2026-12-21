import { queryGraphReceipt } from './graph-receipt-query.mjs';
import { queryDataReceipt } from './data/data-receipt-query.mjs';
import { receiptQueryArguments } from './receipt-query-internal.mjs';

export { queryGraphReceipt, queryDataReceipt };
export { receiptQueryArguments, RECEIPT_QUERY_LIMITS } from './receipt-query-internal.mjs';

export function queryReceipt(input, receipt) {
  const args = receiptQueryArguments(input);
  return args.domain === 'graph' ? queryGraphReceipt(args, receipt) : queryDataReceipt(args, receipt);
}
