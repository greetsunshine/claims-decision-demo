'use strict';

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, details) => new HttpError(400, 'INVALID_INPUT', message, details);
const unauthorized = (message) => new HttpError(401, 'UNAUTHORIZED', message);
const notFound = (message) => new HttpError(404, 'NOT_FOUND', message);
const conflict = (message, details) => new HttpError(409, 'CONFLICT', message, details);

module.exports = { HttpError, badRequest, unauthorized, notFound, conflict };
