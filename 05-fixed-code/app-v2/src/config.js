'use strict';

const MIN_SECRET_LENGTH = 32;

class ConfigError extends Error {
  constructor(problems) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Reads and validates configuration. Throws ConfigError listing every
 * problem at once, so the service refuses to start instead of running
 * half-configured.
 */
function loadConfig(env = process.env) {
  const problems = [];

  const mongoUri = (env.MONGODB_URI || '').trim();
  if (!mongoUri) problems.push('MONGODB_URI is required');
  else if (!/^mongodb(\+srv)?:\/\//.test(mongoUri)) {
    problems.push('MONGODB_URI must start with mongodb:// or mongodb+srv://');
  }

  const secret = (name) => {
    const value = env[name];
    if (!value) {
      problems.push(`${name} is required`);
      return undefined;
    }
    if (value.length < MIN_SECRET_LENGTH) {
      problems.push(`${name} must be at least ${MIN_SECRET_LENGTH} characters`);
    }
    return value;
  };
  const authJwtSecret = secret('AUTH_JWT_SECRET');
  const fraudWebhookSecret = secret('FRAUD_WEBHOOK_SECRET');
  if (authJwtSecret && fraudWebhookSecret && authJwtSecret === fraudWebhookSecret) {
    problems.push('AUTH_JWT_SECRET and FRAUD_WEBHOOK_SECRET must be different');
  }

  let port = 3000;
  if (env.PORT !== undefined && env.PORT !== '') {
    port = Number(env.PORT);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      problems.push('PORT must be an integer between 0 and 65535');
    }
  }

  if (problems.length) throw new ConfigError(problems);

  return Object.freeze({ mongoUri, authJwtSecret, fraudWebhookSecret, port });
}

module.exports = { loadConfig, ConfigError, MIN_SECRET_LENGTH };
