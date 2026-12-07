'use strict';

const { Claim } = require('./Claim');
const { Payout } = require('./Payout');
const { Alert } = require('./Alert');
const { AuditLog } = require('./AuditLog');
const { IdempotencyRecord } = require('./IdempotencyRecord');
const { WebhookDelivery } = require('./WebhookDelivery');

const ALL_MODELS = [Claim, Payout, Alert, AuditLog, IdempotencyRecord, WebhookDelivery];

module.exports = { Claim, Payout, Alert, AuditLog, IdempotencyRecord, WebhookDelivery, ALL_MODELS };
