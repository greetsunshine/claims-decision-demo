'use strict';

const CURRENCY = 'INR';

function isValidAmountPaise(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/** Schema fragment for money: whole paise, INR only. */
const moneyFields = {
  amountPaise: {
    type: Number,
    required: true,
    validate: { validator: isValidAmountPaise, message: 'amountPaise must be a positive whole number of paise' },
  },
  currency: {
    type: String,
    required: true,
    enum: { values: [CURRENCY], message: 'currency must be INR' },
  },
};

module.exports = { CURRENCY, isValidAmountPaise, moneyFields };
