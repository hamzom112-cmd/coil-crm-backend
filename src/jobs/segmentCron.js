// Background job: re-evaluates segmentation rules for ALL customers on a
// schedule (default: every 30 minutes). This is a safety net — purchases.js
// already calls evaluateCustomer() synchronously right after each new
// purchase, so a customer's segment updates immediately. The cron catches
// any drift (e.g. rules edited via the Segments screen, manual DB edits).
const cron = require('node-cron');
const { evaluateAllCustomers } = require('../services/segmentEngine');

function startSegmentCron() {
  // Every 30 minutes: "*/30 * * * *"
  cron.schedule('*/30 * * * *', async () => {
    try {
      const count = await evaluateAllCustomers();
      console.log(`[segmentCron] Re-evaluated ${count} customers at ${new Date().toISOString()}`);
    } catch (err) {
      console.error('[segmentCron] Failed:', err);
    }
  });
  console.log('[segmentCron] Scheduled (every 30 minutes).');
}

module.exports = { startSegmentCron };
