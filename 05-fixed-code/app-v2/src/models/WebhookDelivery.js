'use strict';

const mongoose = require('mongoose');

// Deliveries older than the 5-minute signature window are rejected anyway;
// a day of history leaves wide margin for clock skew.
const DELIVERY_RETENTION_SECONDS = 24 * 60 * 60;

const webhookDeliverySchema = new mongoose.Schema(
  {
    source: { type: String, required: true },
    deliveryId: { type: String, required: true },
    receivedAt: { type: Date, required: true },
  },
  { strict: 'throw', versionKey: false },
);

webhookDeliverySchema.index(
  { source: 1, deliveryId: 1 },
  { unique: true, name: 'cds_webhook_source_delivery_unique' },
);
webhookDeliverySchema.index(
  { receivedAt: 1 },
  { expireAfterSeconds: DELIVERY_RETENTION_SECONDS, name: 'cds_webhook_receivedAt_ttl' },
);

const WebhookDelivery =
  mongoose.models.WebhookDelivery ||
  mongoose.model('WebhookDelivery', webhookDeliverySchema, 'webhook_deliveries');

module.exports = { WebhookDelivery, DELIVERY_RETENTION_SECONDS };
